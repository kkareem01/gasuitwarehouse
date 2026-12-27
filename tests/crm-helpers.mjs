/** Throwaway database, fake requests and made-up customers for the staff tests. */

import { before, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'gasw-crm-'));
process.env.TURSO_DATABASE_URL = `file:${join(dir, 'crm.db')}`;
process.env.TURSO_AUTH_TOKEN = '';
process.env.DRY_RUN_EMAIL = 'true';
process.env.DRY_RUN_SMS = 'true';

// Imported after the settings above, which these modules read.
export const { getDb, ensureBootstrapped } = await import('../lib/db.mjs');
export const store = await import('../lib/store.mjs');
export const orders = await import('../lib/special-orders-store.mjs');
export const sales = await import('../lib/sales-store.mjs');
export const { getTodayView, searchCustomers } = await import('../lib/staff-crm-store.mjs');
export const crmHandlers = await import('../lib/handlers-staff-crm.mjs');
export const salesHandlers = await import('../lib/handlers-sales.mjs');
export const handlers = await import('../lib/handlers.mjs');
export const { toCsv } = await import('../lib/csv.mjs');
export const { runNurtureT1, runNurtureDayOf } = await import('../lib/cron.mjs');
const ids = await import('../lib/id.mjs');

export const TODAY = '2030-05-15';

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

export async function call(handler, url, body, opts) {
  const r = res();
  await handler(req(url, body, opts), r);
  return r;
}

export function booking(date, time, customer = {}, extra = {}) {
  return store.createBooking({
    audience: 'general',
    customer: { firstName: 'Test', lastName: 'Person', phone: '(404) 555-0100', email: 't@example.com', ...customer },
    answers: {},
    slot: { date, time, durationMinutes: 30, tz: 'America/New_York' },
    consent: true,
    ...extra,
  }, ids.newBookingId).then((r) => r.booking);
}

export function intake(fields = {}) {
  return store.createIntake({
    firstName: 'Maria', lastName: 'Lopez', phone: '(470) 555-1234', email: 'maria@example.com',
    suitSize: '', suitColor: '', ticketNumber: 'T-4521', tailoringNotes: 'Hem',
    needByDate: '2030-05-16', ...fields,
  }, ids.newIntakeId).then((r) => r.intake);
}

export function order(fields = {}) {
  return orders.createSpecialOrder({
    firstName: 'Maria', lastName: 'Lopez', phone: '(470) 555-1234', email: '',
    itemType: 'suit', color: 'navy', size: '42R', needByDate: '', ...fields,
  }, ids.newSpecialOrderId).then((r) => r.order);
}

export async function wipe() {
  for (const t of ['bookings', 'intakes', 'special_orders', 'nurture_sent', 'ad_spend']) {
    await getDb().execute(`DELETE FROM ${t}`);
  }
}

before(async () => { await ensureBootstrapped(); });
after(async () => { getDb().close(); await rm(dir, { recursive: true, force: true }); });
