/**
 * Read-only queries that look across tailoring, special orders and
 * appointments: status counts, the Today view, and customer lookup.
 */

import { getDb } from './db.mjs';
import { rowToBooking, rowToIntake, BOOKING_SEARCH, INTAKE_SEARCH } from './store.mjs';
import { rowToSpecialOrder, ORDER_SEARCH } from './special-orders-store.mjs';
import { phoneDigitsSql, searchClause, storeToday } from './list-query.mjs';
import { addDays } from './slots.mjs';

const DUE_SOON_DAYS = 3;
const TODAY_LIST_LIMIT = 50;
const MATCH_LIMIT = 60;
const MAX_CUSTOMERS = 25;
const MIN_QUERY_LENGTH = 2;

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
    name: `${person.firstName || ''} ${person.lastName || ''}`.trim(),
    phone: person.phone || '',
    email: (person.email || '').toLowerCase(),
  };
}

function keysOf(entry) {
  const keys = [
    entry.phone && `p:${entry.phone.replace(/\D/g, '')}`,
    entry.email && `e:${entry.email}`,
  ].filter(Boolean);
  // Nothing to match on: the record stands alone rather than joining a namesake.
  return keys.length > 0 ? keys : [`id:${entry.record.id}`];
}

/** Merge entries that share a phone or an email into groups. */
function groupEntries(entries) {
  return entries.reduce((groups, entry) => {
    const keys = keysOf(entry);
    const touching = groups.filter((g) => keys.some((k) => g.keys.includes(k)));
    const rest = groups.filter((g) => !touching.includes(g));
    return [...rest, {
      keys: [...new Set([...touching.flatMap((g) => g.keys), ...keys])],
      entries: [...touching.flatMap((g) => g.entries), entry],
    }];
  }, []);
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

/** The same people's other records, which the typed words may not have matched. */
async function findRelated(entries) {
  const phones = [...new Set(entries.map((e) => e.phone.replace(/\D/g, '')).filter(Boolean))];
  const emails = [...new Set(entries.map((e) => e.email).filter(Boolean))];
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

function toCustomer({ entries }) {
  const newest = [...entries].sort((a, b) => (a.record.createdAt < b.record.createdAt ? 1 : -1));
  const recordsOf = (type) => newest.filter((e) => e.type === type).map((e) => e.record);
  const unique = (field) => [...new Set(newest.map((e) => e[field]).filter(Boolean))];
  const bookings = recordsOf('bookings');
  return {
    name: unique('name')[0] || 'No name on file',
    otherNames: unique('name').slice(1),
    phones: unique('phone'),
    emails: unique('email'),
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

  const related = await findRelated(matches);
  const byId = new Map([...matches, ...related].map((e) => [e.record.id, e]));
  return groupEntries([...byId.values()])
    .map(toCustomer)
    .sort((a, b) => (a.lastActivity < b.lastActivity ? 1 : -1))
    .slice(0, MAX_CUSTOMERS);
}
