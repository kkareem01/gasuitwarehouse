/**
 * Staff portal: search, ordering, counts, Today view, customer lookup,
 * reminder consent, CSV safety. Runs on its own throwaway database.
 * Run: npm test
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'gasw-crm-'));
process.env.TURSO_DATABASE_URL = `file:${join(dir, 'crm.db')}`;
process.env.TURSO_AUTH_TOKEN = '';
process.env.DRY_RUN_EMAIL = 'true';
process.env.DRY_RUN_SMS = 'true';

const { getDb, ensureBootstrapped } = await import('../lib/db.mjs');
const store = await import('../lib/store.mjs');
const orders = await import('../lib/special-orders-store.mjs');
const { getTodayView, searchCustomers } = await import('../lib/staff-crm-store.mjs');
const crmHandlers = await import('../lib/handlers-staff-crm.mjs');
const handlers = await import('../lib/handlers.mjs');
const { toCsv } = await import('../lib/csv.mjs');
const { runNurtureT1 } = await import('../lib/cron.mjs');
const ids = await import('../lib/id.mjs');

const TODAY = '2030-05-15';

function req(url, body, { auth = true } = {}) {
  return {
    method: body ? 'POST' : 'GET',
    url,
    headers: auth ? { authorization: `Bearer ${process.env.STAFF_TOKEN}` } : {},
    socket: { remoteAddress: '127.0.0.1' },
    body,
  };
}

function res() {
  const out = { status: 0, raw: '' };
  return {
    out,
    get json() { return JSON.parse(out.raw); },
    setHeader() {},
    writeHead(status) { out.status = status; },
    end(payload) { out.raw = payload || ''; },
  };
}

async function call(handler, url, body, opts) {
  const r = res();
  await handler(req(url, body, opts), r);
  return r;
}

let clock = 0;
function booking(date, time, customer = {}, extra = {}) {
  return store.createBooking({
    audience: 'general',
    customer: { firstName: 'Test', lastName: 'Person', phone: '(404) 555-0100', email: 't@example.com', ...customer },
    answers: {},
    slot: { date, time, durationMinutes: 30, tz: 'America/New_York' },
    consent: true,
    ...extra,
  }, ids.newBookingId).then((r) => r.booking);
}

function intake(fields = {}) {
  clock += 1;
  return store.createIntake({
    firstName: 'Maria', lastName: 'Lopez', phone: '(470) 555-1234', email: 'maria@example.com',
    suitSize: '', suitColor: '', ticketNumber: 'T-4521', tailoringNotes: 'Hem',
    needByDate: '2030-05-16', ...fields,
  }, ids.newIntakeId).then((r) => r.intake);
}

function order(fields = {}) {
  return orders.createSpecialOrder({
    firstName: 'Maria', lastName: 'Lopez', phone: '(470) 555-1234', email: '',
    itemType: 'suit', color: 'navy', size: '42R', needByDate: '', ...fields,
  }, ids.newSpecialOrderId).then((r) => r.order ?? r.data ?? r);
}

before(async () => { await ensureBootstrapped(); });
after(async () => { getDb().close(); await rm(dir, { recursive: true, force: true }); });

async function wipe() {
  for (const t of ['bookings', 'intakes', 'special_orders', 'nurture_sent']) {
    await getDb().execute(`DELETE FROM ${t}`);
  }
}

test('intake search: phone in any format, ticket number, full name', async () => {
  await wipe();
  const a = await intake();
  await intake({ firstName: 'Someone', lastName: 'Else', phone: '(678) 555-9999', email: 'x@example.com', ticketNumber: '88' });
  for (const q of ['4705551234', '470-555-1234', '+1 470 555 1234', '5551234', 't-4521', 'maria lopez', 'LOPEZ', 'maria@']) {
    const rows = await store.listIntakes({ search: q });
    assert.deepEqual(rows.map((r) => r.id), [a.id], `query "${q}"`);
  }
});

test('search treats % and _ as plain characters', async () => {
  assert.equal((await store.listIntakes({ search: '%' })).length, 0);
  assert.equal((await store.listIntakes({ search: '_' })).length, 0);
});

test('booking search matches values, not JSON key names', async () => {
  await wipe();
  const b = await booking('2030-05-20', '10:00', { firstName: 'Dre', lastName: 'Hall', phone: '(770) 555-2222', email: 'dre@example.com' });
  assert.equal((await store.listBookings({ search: 'firstname' })).length, 0);
  for (const q of ['7705552222', 'dre hall', b.id]) {
    assert.equal((await store.listBookings({ search: q })).length, 1, q);
  }
});

test('special order search: phone digits and full name', async () => {
  await wipe();
  await order();
  for (const q of ['4705551234', 'maria lopez', 'navy', '42r']) {
    assert.equal((await orders.listSpecialOrders({ search: q })).length, 1, q);
  }
});

test('bookings list: upcoming soonest first, then most recent past', async () => {
  await wipe();
  for (const d of ['2030-05-01', '2030-05-10', '2030-05-15', '2030-06-01']) await booking(d, '10:00');
  const rows = await store.listBookings({ today: TODAY });
  assert.deepEqual(rows.map((r) => r.slot.date), ['2030-05-15', '2030-06-01', '2030-05-10', '2030-05-01']);
});

test('intakes list: open work by need-by date, picked-up last', async () => {
  await wipe();
  const done = await intake({ needByDate: '2030-01-01' });
  await store.updateIntakeTailorStatus(done.id, 'picked_up');
  await intake({ needByDate: '2030-05-20' });
  await intake({ needByDate: '2030-05-02' });
  const rows = await store.listIntakes({});
  assert.deepEqual(rows.map((r) => r.needByDate), ['2030-05-02', '2030-05-20', '2030-01-01']);
});

test('list endpoint returns counts for every status and a hasMore flag', async () => {
  const r = await call(handlers.handleAdminListIntakes, '/api/admin/intakes?status=pending&limit=1');
  assert.equal(r.out.status, 200);
  assert.deepEqual(r.json.counts, { pending: 2, sent: 0, back: 0, picked_up: 1, all: 3 });
  assert.equal(r.json.intakes.length, 1);
  assert.equal(r.json.hasMore, true);
});

test('CSV export is not capped at 200 rows', async () => {
  await wipe();
  for (let i = 0; i < 205; i += 1) await intake({ ticketNumber: String(i) });
  const r = await call(handlers.handleAdminListIntakes, '/api/admin/intakes?format=csv');
  assert.equal(r.out.raw.split('\r\n').length, 206);
});

test('CSV neutralises spreadsheet formulas and still quotes commas', () => {
  assert.equal(toCsv(['a', 'b'], [['=1+1', 'x, "y"']]), 'a,b\r\n\'=1+1,"x, ""y"""');
  assert.equal(toCsv(['a'], [['@SUM(A1)'], ['+1'], ['-1'], ['ok'], [null]]), "a\r\n'@SUM(A1)\r\n'+1\r\n'-1\r\nok\r\n");
});

test('an appointment status can be set back to Booked', async () => {
  await wipe();
  const b = await booking('2030-05-20', '10:00');
  await store.updateBookingStaffStatus(b.id, 'no_show');
  assert.equal((await store.updateBookingStaffStatus(b.id, 'new')).ok, true);
  assert.equal(await store.countNewBookings(), 1);
});

test('manual booking: text consent is off unless staff tick it', async () => {
  await wipe();
  const base = { audience: 'general', firstName: 'A', lastName: 'B', phone: '4045550123', slotDate: '2030-05-20' };
  const off = await call(handlers.handleAdminCreateBooking, '/x', { ...base, slotTime: '10:00' });
  const on = await call(handlers.handleAdminCreateBooking, '/x', { ...base, slotTime: '11:00', smsConsent: true });
  assert.equal((await store.findBookingById(off.json.data.id)).consent, false);
  assert.equal((await store.findBookingById(on.json.data.id)).consent, true);

  const edited = await call(handlers.handleAdminEditBooking, '/x', { id: off.json.data.id, email: '', smsConsent: true });
  assert.equal(edited.out.status, 200, 'a booking with no email stays editable');
  assert.equal(edited.json.data.consent, true);
});

test('reminders: no text without consent, no email without an address', async () => {
  await wipe();
  const t = new Date();
  t.setUTCDate(t.getUTCDate() + 1);
  const tomorrow = t.toISOString().slice(0, 10);
  await booking(tomorrow, '10:00');
  await booking(tomorrow, '11:00', { email: '' }, { consent: false });
  const result = await runNurtureT1();
  assert.deepEqual(
    { sent: result.sent, failed: result.failed, smsSent: result.smsSent, smsFailed: result.smsFailed },
    { sent: 1, failed: 0, smsSent: 1, smsFailed: 0 },
  );
});

test('Today view groups what needs attention', async () => {
  await wipe();
  const today = await booking(TODAY, '14:00');
  const tomorrow = await booking('2030-05-16', '09:00');
  await booking('2030-05-17', '09:00');
  const stale = await booking('2030-05-14', '09:00');
  const settled = await booking('2030-05-13', '09:00');
  await store.updateBookingStaffStatus(settled.id, 'closed');

  const overdue = await intake({ needByDate: '2030-05-10' });
  const soon = await intake({ needByDate: '2030-05-18' });
  await intake({ needByDate: '2030-05-19' });
  const ready = await intake({ needByDate: '2030-05-10' });
  await store.updateIntakeTailorStatus(ready.id, 'back');

  await order();
  const arrived = (await orders.listSpecialOrders({}))[0];
  await orders.updateSpecialOrderStatus(arrived.id, 'arrived');

  const v = await getTodayView(TODAY);
  assert.deepEqual(v.appointmentsToday.map((b) => b.id), [today.id]);
  assert.deepEqual(v.appointmentsTomorrow.map((b) => b.id), [tomorrow.id]);
  assert.deepEqual(v.needsOutcome.map((b) => b.id), [stale.id]);
  assert.deepEqual(v.intakesDue.map((i) => i.id), [overdue.id, soon.id]);
  assert.deepEqual(v.intakesToNotify.map((i) => i.id), [ready.id]);
  assert.deepEqual(v.ordersToNotify.map((o) => o.id), [arrived.id]);
});

test('customer search joins tailoring, orders and appointments', async () => {
  await wipe();
  await intake();
  await order();
  const b = await booking('2030-05-20', '10:00', { firstName: 'Maria', lastName: 'Lopez', phone: '(678) 555-0000', email: 'MARIA@example.com' });
  await getDb().execute({ sql: 'UPDATE bookings SET sale_amount_cents = 41200 WHERE id = ?', args: [b.id] });
  await intake({ firstName: 'Other', lastName: 'Guy', phone: '(678) 555-7777', email: 'o@example.com', ticketNumber: '1' });

  // The ticket number lives only on the intake; the rest is found by phone/email.
  const found = await searchCustomers('T-4521');
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'Maria Lopez');
  assert.equal(found[0].intakes.length, 1);
  assert.equal(found[0].orders.length, 1);
  assert.equal(found[0].bookings.length, 1);
  assert.equal(found[0].totalSpentCents, 41200);
});

test('customer search keeps contactless records apart and ignores tiny queries', async () => {
  await wipe();
  await order({ firstName: 'Sam', lastName: 'One', phone: '', email: '' });
  await order({ firstName: 'Sam', lastName: 'Two', phone: '', email: '' });
  assert.equal((await searchCustomers('sam')).length, 2);
  assert.deepEqual(await searchCustomers('s'), []);
});

test('new endpoints require staff sign-in', async () => {
  for (const [h, url] of [
    [crmHandlers.handleAdminToday, '/api/admin/today'],
    [crmHandlers.handleAdminCustomerSearch, '/api/admin/customer-search?q=maria'],
  ]) {
    assert.equal((await call(h, url, null, { auth: false })).out.status, 401);
    assert.equal((await call(h, url)).out.status, 200);
  }
});

test('month to date compares the same number of days, and never runs past a short month', async () => {
  const { getMonthToDate } = await import('../lib/sales-store.mjs');
  const { recordBookingSale } = await import('../lib/sales-store.mjs');
  const sale = async (date, time, amountCents) => {
    const made = await booking(date, time, { phone: '(404) 555-7788' });
    await recordBookingSale(made.id, { amountCents, notes: '' });
  };
  await sale('2031-03-05', '10:00', 10000);
  await sale('2031-03-20', '10:00', 99900); // later than "today": not counted yet
  await sale('2031-02-05', '10:00', 20000);
  await sale('2031-02-06', '10:00', 40000);
  await sale('2031-02-25', '10:00', 77700); // after the 10th: not a fair comparison

  const stats = await getMonthToDate('2031-03-10');
  assert.deepEqual(stats.thisMonth, { customers: 1, revenueCents: 10000, aovCents: 10000 });
  assert.deepEqual(stats.lastMonth, { customers: 2, revenueCents: 60000, aovCents: 30000 });
  assert.equal(stats.lastMonthThrough, '2031-02-10');

  const end = await getMonthToDate('2031-03-31');
  assert.equal(end.lastMonthThrough, '2031-02-28');
  assert.equal(end.lastMonth.customers, 3);
  assert.equal((await getMonthToDate('2031-01-15')).lastMonthThrough, '2030-12-15');
});

test('revenue stats say whether Google Ads is connected', async () => {
  const { handleAdminRevenueStats } = await import('../lib/handlers-sales.mjs');
  const r = await call(handleAdminRevenueStats, '/api/admin/revenue-stats?months=12');
  assert.equal(r.json.adsConnected, false);
  assert.ok(r.json.monthToDate.lastMonthThrough);
});
