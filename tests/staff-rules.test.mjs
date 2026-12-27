/**
 * Staff portal rules that decide who gets contacted and whose records are
 * whose: customer matching, reminders, pickup notices, sales.
 * Run: npm test
 */

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  booking, call, getDb, getTodayView, handlers, intake, order, orders, runNurtureDayOf, runNurtureT1,
  sales, salesHandlers, searchCustomers, store, wipe,
} from './crm-helpers.mjs';
import { addDays, nowInTz } from '../lib/slots.mjs';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(process.env)) if (key.startsWith('GOOGLE_ADS_')) delete process.env[key];
});

const utcDay = (offset) => addDays(new Date().toISOString().slice(0, 10), offset);
const run = (r) => ({ sent: r.sent, smsSent: r.smsSent });

// --- whose records are whose -----------------------------------------------

test('strangers who share a placeholder email stay separate people', async () => {
  await wipe();
  await intake({ firstName: 'Maria', lastName: 'Lopez', phone: '(470) 555-0001', email: 'none@none.com' });
  await intake({ firstName: 'Bob', lastName: 'Smith', phone: '(470) 555-0002', email: 'none@none.com' });
  const carl = await booking('2030-05-20', '10:00', { firstName: 'Carl', lastName: 'Jones', phone: '(470) 555-0003', email: 'none@none.com' });
  await sales.recordBookingSale(carl.id, { amountCents: 90000 });

  const found = await searchCustomers('maria');
  assert.deepEqual(found.map((c) => c.name), ['Maria Lopez']);
  assert.deepEqual(found[0].phones, ['(470) 555-0001']);
  assert.equal(found[0].totalSpentCents, 0);
  assert.deepEqual(found[0].sharesWith, [], 'a placeholder is not a real link');
});

test('two people with the same made-up first name and placeholder contacts are not joined', async () => {
  await wipe();
  await intake({ firstName: 'Maria', lastName: 'Lopez', phone: '(470) 555-0001', email: 'na@na.com' });
  await intake({ firstName: 'Maria', lastName: 'Garcia', phone: '(470) 555-0002', email: 'na@na.com' });
  assert.equal((await searchCustomers('maria')).length, 2);
});

test('family on one phone are separate people, and each says who shares it', async () => {
  await wipe();
  await intake({ firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.com' });
  await intake({ firstName: 'Diego', lastName: 'Lopez', email: 'diego@example.com' });
  const [maria, ...others] = await searchCustomers('maria');
  assert.equal(others.length, 0);
  assert.equal(maria.name, 'Maria Lopez');
  assert.deepEqual(maria.emails, ['maria@example.com']);
  assert.deepEqual(maria.sharesWith, ['Diego Lopez']);
});

test('one person is joined across a new last name, accents, and a nameless order', async () => {
  await wipe();
  await intake({ firstName: 'José', lastName: 'Lopez' });
  await intake({ firstName: 'Jose', lastName: 'Lopez-Ruiz' });
  await order({ firstName: '', lastName: '' });
  const found = await searchCustomers('4705551234');
  assert.equal(found.length, 1);
  assert.equal(found[0].intakes.length, 2);
  assert.equal(found[0].orders.length, 1);
});

test('a nameless record on a shared phone does not join two people', async () => {
  await wipe();
  await order({ firstName: '', lastName: '' });
  await intake({ firstName: 'Maria' });
  await intake({ firstName: 'Diego' });
  assert.deepEqual((await searchCustomers('4705551234')).map((c) => c.name).sort(), ['Diego Lopez', 'Maria Lopez', 'No name on file']);
});

test('customer history follows a person from phone to a second email', async () => {
  await wipe();
  await intake({ email: 'first@example.com' });
  await order({ email: 'second@example.com' });
  await booking('2030-05-20', '10:00', { firstName: 'Maria', lastName: 'Lopez', phone: '(678) 555-0009', email: 'second@example.com' });
  const [maria] = await searchCustomers('T-4521');
  assert.equal(maria.bookings.length, 1);
});

test('each contact carries the name and email it was given with', async () => {
  await wipe();
  await intake({ phone: '(470) 555-0001', email: 'maria@example.com' });
  await booking('2030-05-20', '10:00', { firstName: 'Maria', lastName: 'Garcia', phone: '(470) 555-0002', email: 'maria@example.com' });
  const [maria] = await searchCustomers('maria');
  assert.deepEqual(
    [...maria.contacts].sort((a, b) => (a.phone < b.phone ? -1 : 1)),
    [
      { name: 'Maria Lopez', phone: '(470) 555-0001', email: 'maria@example.com' },
      { name: 'Maria Garcia', phone: '(470) 555-0002', email: 'maria@example.com' },
    ],
  );
});

// --- finding names ------------------------------------------------------------

test('search ignores accents, capitals and curly apostrophes', async () => {
  await wipe();
  await intake({ firstName: 'Ángel', lastName: 'Ñúñez', phone: '(470) 555-0001' });
  await intake({ firstName: 'José', lastName: 'O’Brien', phone: '(470) 555-0002' });
  await booking('2030-05-20', '10:00', { firstName: 'Élodie', lastName: "D'Souza", phone: '(470) 555-0003', email: '' });
  for (const [q, last] of [
    ['Ángel', 'Ñúñez'], ['angel', 'Ñúñez'], ['ñúñez', 'Ñúñez'], ['NUNEZ', 'Ñúñez'],
    ['jose', 'O’Brien'], ["o'brien", 'O’Brien'], ['O’BRIEN', 'O’Brien'],
  ]) {
    assert.deepEqual((await store.listIntakes({ search: q })).map((r) => r.lastName), [last], q);
    assert.equal((await searchCustomers(q)).length, 1, `customer search "${q}"`);
  }
  for (const q of ['elodie', 'd’souza']) assert.equal((await store.listBookings({ search: q })).length, 1, q);
  for (const q of ['*', '?', '[a-z]', '^']) assert.equal((await store.listIntakes({ search: q })).length, 0, q);
});

// --- reminders -----------------------------------------------------------------

test('a rescheduled appointment gets its reminders again', async () => {
  await wipe();
  const b = await booking(utcDay(1), '10:00');
  assert.deepEqual(run(await runNurtureT1()), { sent: 1, smsSent: 1 });
  await store.updateBookingFields(b.id, { slotDate: utcDay(8) });
  await store.updateBookingFields(b.id, { slotDate: utcDay(1), slotTime: '15:00' });
  assert.deepEqual(run(await runNurtureT1()), { sent: 1, smsSent: 1 });
});

test('edits that keep the date do not send a reminder twice', async () => {
  await wipe();
  const b = await booking(utcDay(1), '10:00');
  await runNurtureT1();
  await store.updateBookingFields(b.id, { slotDate: utcDay(1), customer: { firstName: 'New' } });
  assert.deepEqual(run(await runNurtureT1()), { sent: 0, smsSent: 0 });
});

test('a move onto a taken slot changes nothing', async () => {
  await wipe();
  await booking(utcDay(2), '10:00');
  const b = await booking(utcDay(1), '10:00');
  await runNurtureT1();
  assert.equal((await store.updateBookingFields(b.id, { slotDate: utcDay(2) })).error, 'SLOT_TAKEN');
  assert.deepEqual(run(await runNurtureT1()), { sent: 0, smsSent: 0 });
});

test('no reminders once an appointment has an outcome', async () => {
  await wipe();
  for (const [time, status] of [['10:00', 'closed'], ['11:00', 'showed'], ['12:00', 'no_show']]) {
    const b = await booking(utcDay(1), time);
    await store.updateBookingStaffStatus(b.id, status);
  }
  await booking(utcDay(1), '13:00');
  assert.deepEqual(run(await runNurtureT1()), { sent: 1, smsSent: 1 });
});

test('"today’s the day" is not sent after the appointment time', async () => {
  await wipe();
  const { date } = nowInTz('America/New_York', new Date('2030-05-15T17:00:00Z')); // 1:00 PM in the store
  await booking(date, '10:00');
  await booking(date, '15:00');
  assert.deepEqual(run(await runNurtureDayOf({ now: new Date('2030-05-15T17:00:00Z') })), { sent: 1, smsSent: 1 });
});

test('older staff-typed appointments lose the consent nobody was asked for, once', async () => {
  await wipe();
  const { migrate } = await import('../lib/migrate.mjs');
  const old = await booking('2030-05-20', '10:00', {}, { userAgent: 'staff-manual-entry' });
  const recent = await booking('2030-05-20', '11:00', {}, { userAgent: 'staff-manual-entry' });
  const online = await booking('2030-05-20', '12:00', {}, { userAgent: 'Safari' });
  const setCreated = (b, at) => getDb().execute({ sql: 'UPDATE bookings SET created_at = ? WHERE id = ?', args: [at, b.id] });
  await setCreated(old, '2026-12-01T15:00:00.000Z');
  await setCreated(online, '2026-12-01T15:00:00.000Z');
  await setCreated(recent, '2026-12-28T15:00:00.000Z');
  const consents = async () => Promise.all([old, recent, online].map(async (b) => (await store.findBookingById(b.id)).consent));

  await getDb().execute('DELETE FROM data_fixes');
  await migrate();
  assert.deepEqual(await consents(), [false, true, true]);

  await store.updateBookingFields(old.id, { consent: true }); // staff asked, customer agreed
  await migrate();
  assert.deepEqual(await consents(), [true, true, true]);
});

// --- pickup and arrival notices ------------------------------------------------

test('work that goes back out needs a new "ready" notice', async () => {
  await wipe();
  const i = await intake();
  const o = await order();
  await store.updateIntakeTailorStatus(i.id, 'back');
  await orders.updateSpecialOrderStatus(o.id, 'arrived');
  await store.markIntakePickupNoticeSent(i.id);
  await orders.markSpecialOrderArrivalNoticeSent(o.id);
  let v = await getTodayView();
  assert.equal(v.intakesToNotify.length + v.ordersToNotify.length, 0);

  await store.updateIntakeTailorStatus(i.id, 'sent');
  await store.updateIntakeTailorStatus(i.id, 'back');
  await orders.updateSpecialOrderStatus(o.id, 'ordered');
  await orders.updateSpecialOrderStatus(o.id, 'arrived');
  v = await getTodayView();
  assert.equal(v.intakesToNotify.length, 1);
  assert.equal(v.ordersToNotify.length, 1);
  assert.equal(v.intakesToNotify[0].pickupNoticeStatus, 'pending');
});

test('undoing a mis-tap keeps the notice, and so does picking up', async () => {
  await wipe();
  const i = await intake();
  const o = await order();
  await store.updateIntakeTailorStatus(i.id, 'back');
  await orders.updateSpecialOrderStatus(o.id, 'arrived');
  await store.markIntakePickupNoticeSent(i.id);
  await orders.markSpecialOrderArrivalNoticeSent(o.id);
  for (const away of ['pending', 'picked_up']) {
    await call(handlers.handleAdminUpdateIntake, '/x', { id: i.id, tailorStatus: away });
    await call(handlers.handleAdminUpdateIntake, '/x', { id: i.id, tailorStatus: 'back', undo: true });
    await call(handlers.handleAdminUpdateSpecialOrderStatus, '/x', { id: o.id, orderStatus: away });
    await call(handlers.handleAdminUpdateSpecialOrderStatus, '/x', { id: o.id, orderStatus: 'arrived', undo: true });
  }
  assert.equal((await store.findIntakeById(i.id)).pickupNoticeStatus, 'sent');
  assert.equal((await orders.findSpecialOrderById(o.id)).arrivalNoticeStatus, 'sent');
});

test('undo removes the date stamp the mis-tap made, and only that one', async () => {
  await wipe();
  const o = await order();
  await orders.updateSpecialOrderStatus(o.id, 'ordered');
  await orders.updateSpecialOrderStatus(o.id, 'arrived');
  await orders.updateSpecialOrderStatus(o.id, 'picked_up');
  await orders.updateSpecialOrderStatus(o.id, 'arrived', { undo: true });
  let now = await orders.findSpecialOrderById(o.id);
  assert.equal(now.pickedUpAt, null);
  assert.ok(now.arrivedAt && now.orderedAt);

  // Mis-tap backwards: undoing it keeps the older stamps.
  await orders.updateSpecialOrderStatus(o.id, 'ordered');
  await orders.updateSpecialOrderStatus(o.id, 'arrived', { undo: true });
  now = await orders.findSpecialOrderById(o.id);
  assert.ok(now.arrivedAt && now.orderedAt);
});

// --- sales ------------------------------------------------------------------------

const statusAndSale = async (id) => {
  const b = await store.findBookingById(id);
  return [b.staffStatus, b.saleAmountCents];
};
const setStatus = (id, staffStatus) => call(handlers.handleAdminUpdateBookingStatus, '/x', { id, staffStatus });
const setSale = (id, amountCents) => call(salesHandlers.handleAdminRecordBookingSale, '/x', { id, amountCents, notes: 'n' });

test('recording a sale settles the appointment', async () => {
  await wipe();
  const b = await booking('2030-05-14', '10:00');
  await setSale(b.id, 50000);
  assert.deepEqual(await statusAndSale(b.id), ['closed', 50000]);
  const [month] = await sales.getRevenueStats();
  assert.equal((await sales.getRevenueStats()).find((m) => m.month === '2030-05').showed, 1, JSON.stringify(month));

  await setSale(b.id, 0);
  assert.deepEqual(await statusAndSale(b.id), ['showed', 0]);
});

test('a sale has to be removed before the appointment can say nobody bought', async () => {
  await wipe();
  const b = await booking('2030-05-14', '10:00');
  await setSale(b.id, 50000);
  for (const status of ['no_show', 'showed', 'new']) {
    const r = await setStatus(b.id, status);
    assert.equal(r.out.status, 409, status);
    assert.equal(r.json.error, 'HAS_SALE');
  }
  const firstRecordedAt = (await store.findBookingById(b.id)).saleRecordedAt;
  assert.equal((await setSale(b.id, null)).out.status, 200);
  assert.deepEqual(await statusAndSale(b.id), ['new', null]);
  assert.equal((await store.findBookingById(b.id)).saleNotes || '', '');
  assert.equal((await setStatus(b.id, 'no_show')).out.status, 200);

  // Google dedups on this time, so a re-entered sale must not get a new one.
  await setSale(b.id, 40000);
  assert.equal((await store.findBookingById(b.id)).saleRecordedAt, firstRecordedAt);
});

test('a missing or wrong sale amount is refused, not treated as "remove"', async () => {
  await wipe();
  const b = await booking('2030-05-14', '10:00');
  for (const bad of [undefined, '', 'abc', -5, 1.5, false, []]) assert.equal((await setSale(b.id, bad)).out.status, 400, String(bad));
});

// --- Google Ads figures -------------------------------------------------------------

const releaseMonth = (month) => call(salesHandlers.handleAdminSetAdSpend, '/x', { month, auto: true });
const thisMonth = () => new Date().toISOString().slice(0, 7);

function fakeAds(results) {
  for (const key of ['DEVELOPER_TOKEN', 'CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN', 'CUSTOMER_ID']) process.env[`GOOGLE_ADS_${key}`] = '1234567890';
  globalThis.fetch = async (url) => (String(url).includes('oauth2')
    ? Response.json({ access_token: 'x', expires_in: 3600 })
    : results ? Response.json([{ results }]) : new Response('no', { status: 500 }));
}

test('"Use Google’s figure" keeps the typed number when Google can’t be reached', async () => {
  await wipe();
  await sales.upsertAdSpend(thisMonth(), 99900);
  assert.equal((await releaseMonth(thisMonth())).json.error, 'NOT_CONFIGURED');
  fakeAds(null);
  const r = await releaseMonth(thisMonth());
  assert.equal(r.json.ok, false);
  const [row] = await sales.listAdSpend();
  assert.deepEqual([row.amountCents, row.source], [99900, 'manual']);
});

test('"Use Google’s figure" is $0 for a month with no ads, and handles older months', async () => {
  await wipe();
  const old = `${Number(thisMonth().slice(0, 4)) - 2}${thisMonth().slice(4)}`;
  for (const month of [thisMonth(), old]) {
    await sales.upsertAdSpend(month, 99900);
    fakeAds([]);
    assert.equal((await releaseMonth(month)).json.ok, true);
    const row = (await sales.listAdSpend()).find((r) => r.month === month);
    assert.deepEqual([row.amountCents, row.source], [0, 'auto'], month);
  }
  await sales.upsertAdSpend(thisMonth(), 99900);
  fakeAds([{ segments: { date: `${thisMonth()}-01` }, metrics: { costMicros: 31500000000 / 100 } }]);
  await releaseMonth(thisMonth());
  assert.equal((await sales.listAdSpend())[0].amountCents, 31500);
  assert.equal((await releaseMonth('2001-01')).json.ok, false, 'too old to ask Google about');
});
