/**
 * Read-only queries that look across tailoring, special orders and
 * appointments: status counts, the Today view, and customer lookup.
 */

import { getDb } from './db.mjs';
import { rowToBooking, rowToIntake, BOOKING_SEARCH, INTAKE_SEARCH } from './store.mjs';
import { rowToSpecialOrder, ORDER_SEARCH } from './special-orders-store.mjs';
import { phoneDigitsSql, searchClause, storeToday } from './list-query.mjs';
import { addDays } from './slots.mjs';
import { groupByPerson, groupsShareContact, usableEmail, usablePhone } from './customer-match.mjs';

const DUE_SOON_DAYS = 3;
const TODAY_LIST_LIMIT = 50;
const MATCH_LIMIT = 60;
const MAX_CUSTOMERS = 25;
const MIN_QUERY_LENGTH = 2;
const MAX_LINK_PASSES = 3;

const STATUS_COLUMNS = {
  intakes: { column: 'tailor_status', statuses: ['pending', 'sent', 'back', 'picked_up'] },
  special_orders: { column: 'order_status', statuses: ['pending', 'ordered', 'arrived', 'picked_up'] },
  bookings: { column: 'staff_status', statuses: ['new', 'no_show', 'showed', 'closed'] },
};

/** @returns e.g. { pending: 4, sent: 2, back: 1, picked_up: 30, all: 37 } */
export async function statusCounts(table) {
  const { column, statuses } = STATUS_COLUMNS[table];
  const rs = await getDb().execute(`SELECT ${column} AS status, COUNT(*) AS n FROM ${table} GROUP BY ${column}`);
  const found = Object.fromEntries(rs.rows.map((r) => [r.status, Number(r.n)]));
  return {
    ...Object.fromEntries(statuses.map((s) => [s, found[s] ?? 0])),
    all: Object.values(found).reduce((sum, n) => sum + n, 0),
  };
}

async function select(sql, args, toRecord) {
  const rs = await getDb().execute({ sql, args });
  return rs.rows.map(toRecord);
}

/** Everything staff should act on. `today` is the store's local date. */
export async function getTodayView(today = storeToday()) {
  const tomorrow = addDays(today, 1);
  const dueBy = addDays(today, DUE_SOON_DAYS);
  const bookingsOn = (date) => select(
    'SELECT * FROM bookings WHERE slot_date = ? ORDER BY slot_time ASC', [date], rowToBooking,
  );

  const [
    appointmentsToday, appointmentsTomorrow, needsOutcome,
    intakesDue, ordersDue, intakesToNotify, ordersToNotify,
  ] = await Promise.all([
    bookingsOn(today),
    bookingsOn(tomorrow),
    select(
      `SELECT * FROM bookings WHERE slot_date < ? AND staff_status = 'new'
       ORDER BY slot_date DESC, slot_time DESC LIMIT ?`,
      [today, TODAY_LIST_LIMIT], rowToBooking,
    ),
    select(
      `SELECT * FROM intakes WHERE need_by_date <= ? AND tailor_status IN ('pending', 'sent')
       ORDER BY need_by_date ASC LIMIT ?`,
      [dueBy, TODAY_LIST_LIMIT], rowToIntake,
    ),
    select(
      `SELECT * FROM special_orders
       WHERE need_by_date != '' AND need_by_date <= ? AND order_status IN ('pending', 'ordered')
       ORDER BY need_by_date ASC LIMIT ?`,
      [dueBy, TODAY_LIST_LIMIT], rowToSpecialOrder,
    ),
    select(
      `SELECT * FROM intakes WHERE tailor_status = 'back' AND pickup_notice_status != 'sent'
       ORDER BY need_by_date ASC LIMIT ?`,
      [TODAY_LIST_LIMIT], rowToIntake,
    ),
    select(
      `SELECT * FROM special_orders WHERE order_status = 'arrived' AND arrival_notice_status != 'sent'
       ORDER BY arrived_at ASC LIMIT ?`,
      [TODAY_LIST_LIMIT], rowToSpecialOrder,
    ),
  ]);

  return {
    today, tomorrow,
    appointmentsToday, appointmentsTomorrow, needsOutcome,
    intakesDue, ordersDue, intakesToNotify, ordersToNotify,
  };
}

// --- customer lookup ----------------------------------------------------------

const SOURCES = [
  { type: 'intakes', table: 'intakes', phone: 'phone', email: 'email', search: INTAKE_SEARCH, toRecord: rowToIntake },
  { type: 'orders', table: 'special_orders', phone: 'phone', email: 'email', search: ORDER_SEARCH, toRecord: rowToSpecialOrder },
  { type: 'bookings', table: 'bookings', phone: BOOKING_SEARCH.phone, email: BOOKING_SEARCH.email, search: BOOKING_SEARCH, toRecord: rowToBooking },
];

function toEntry(type, record) {
  const person = record.customer || record;
  return {
    type,
    record,
    firstName: person.firstName || '',
    name: `${person.firstName || ''} ${person.lastName || ''}`.trim(),
    phone: person.phone || '',
    email: (person.email || '').toLowerCase(),
  };
}

async function findMatches(query) {
  const lists = await Promise.all(SOURCES.map((s) => {
    const clause = searchClause(query, s.search);
    return select(
      `SELECT * FROM ${s.table} WHERE ${clause.sql} ORDER BY created_at DESC LIMIT ?`,
      [...clause.args, MATCH_LIMIT],
      (row) => toEntry(s.type, s.toRecord(row)),
    );
  }));
  return lists.flat();
}

/** Every record that uses one of these entries' phones or emails. */
async function findByContact(entries) {
  const unique = (list) => [...new Set(list.filter(Boolean))];
  const phones = unique(entries.map((e) => usablePhone(e.phone)));
  const emails = unique(entries.map((e) => usableEmail(e.email)));
  if (phones.length + emails.length === 0) return [];
  const marks = (list) => list.map(() => '?').join(', ');

  const lists = await Promise.all(SOURCES.map((s) => {
    const where = [
      phones.length > 0 && `${phoneDigitsSql(s.phone)} IN (${marks(phones)})`,
      emails.length > 0 && `LOWER(${s.email}) IN (${marks(emails)})`,
    ].filter(Boolean).join(' OR ');
    return select(
      `SELECT * FROM ${s.table} WHERE ${where} ORDER BY created_at DESC`,
      [...phones, ...emails],
      (row) => toEntry(s.type, s.toRecord(row)),
    );
  }));
  return lists.flat();
}

/**
 * Add the matched people's other records, then the records those lead to
 * (phone, then a second email), stopping when a pass finds nothing new.
 * @returns { people, others } groups holding a match, and groups that don't
 */
async function gatherPeople(matches) {
  const matched = new Set(matches.map((e) => e.record.id));
  const isMatch = (group) => group.some((e) => matched.has(e.record.id));
  let entries = matches;
  let frontier = matches;
  let groups = groupByPerson(entries);

  for (let pass = 0; pass < MAX_LINK_PASSES && frontier.length > 0; pass += 1) {
    const known = new Set(entries.map((e) => e.record.id));
    const found = (await findByContact(frontier)).filter((e) => !known.has(e.record.id));
    entries = [...entries, ...found];
    groups = groupByPerson(entries);
    // Follow the person's own new records, never a relative's.
    const theirs = new Set(groups.filter(isMatch).flat());
    frontier = found.filter((e) => theirs.has(e));
  }
  return { people: groups.filter(isMatch), others: groups.filter((g) => !isMatch(g)) };
}

/** One line per phone (then per leftover email), each with the name it came with. */
function contactsOf(newest) {
  const digits = (e) => e.phone.replace(/\D/g, '');
  const withPhone = newest.filter((e, i) => e.phone && newest.findIndex((x) => digits(x) === digits(e)) === i)
    .map((e) => ({
      name: e.name,
      phone: e.phone,
      email: e.email || newest.find((x) => digits(x) === digits(e) && x.email)?.email || '',
    }));
  const shown = new Set(withPhone.map((c) => c.email));
  const emailOnly = newest.filter((e, i) => e.email && !shown.has(e.email) && newest.findIndex((x) => x.email === e.email) === i)
    .map((e) => ({ name: e.name, phone: '', email: e.email }));
  return [...withPhone, ...emailOnly];
}

function toCustomer(entries, otherGroups) {
  const newest = [...entries].sort((a, b) => (a.record.createdAt < b.record.createdAt ? 1 : -1));
  const recordsOf = (type) => newest.filter((e) => e.type === type).map((e) => e.record);
  const unique = (list, field) => [...new Set(list.map((e) => e[field]).filter(Boolean))];
  const bookings = recordsOf('bookings');
  const names = unique(newest, 'name');
  return {
    name: names[0] || 'No name on file',
    otherNames: names.slice(1),
    phones: unique(newest, 'phone'),
    emails: unique(newest, 'email'),
    contacts: contactsOf(newest),
    // Other people on the same phone or email, e.g. a parent and a child.
    sharesWith: [...new Set(otherGroups.filter((g) => groupsShareContact(entries, g)).flatMap((g) => unique(g, 'name').slice(0, 1)))],
    totalSpentCents: bookings.reduce((sum, b) => sum + (b.saleAmountCents || 0), 0),
    lastActivity: newest[0].record.createdAt,
    intakes: recordsOf('intakes'),
    orders: recordsOf('orders'),
    bookings,
  };
}

/**
 * Find people by name, phone (any format), email, ticket number or record ID.
 * Nothing is merged in the database; records are only grouped for display.
 */
export async function searchCustomers(query) {
  const q = typeof query === 'string' ? query.trim() : '';
  if (q.length < MIN_QUERY_LENGTH) return [];
  const matches = await findMatches(q);
  if (matches.length === 0) return [];

  const { people, others } = await gatherPeople(matches);
  return people
    .map((group) => toCustomer(group, [...people.filter((g) => g !== group), ...others]))
    .sort((a, b) => (a.lastActivity < b.lastActivity ? 1 : -1))
    .slice(0, MAX_CUSTOMERS);
}
