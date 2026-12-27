/**
 * Staff portal read endpoints:
 *   GET /api/admin/today                  → the Today tab
 *   GET /api/admin/customer-search?q=...  → customers with their full history
 */

import { ensureBootstrapped } from './db.mjs';
import { verifyStaffAuth, staffUnauthorized } from './handlers.mjs';
import { getTodayView, searchCustomers } from './staff-crm-store.mjs';
import * as log from './log.mjs';

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function staffRead(name, load) {
  return async function handler(req, res) {
    if (!verifyStaffAuth(req)) return staffUnauthorized(res);
    try {
      await ensureBootstrapped();
      const url = new URL(req.url, 'http://localhost');
      return sendJson(res, 200, { ok: true, ...(await load(url.searchParams)) });
    } catch (e) {
      log.error(`admin ${name} crash`, e?.message || e);
      return sendJson(res, 500, { ok: false, error: 'Something went wrong on the server. Try again.' });
    }
  };
}

export const handleAdminToday = staffRead('today', () => getTodayView());

export const handleAdminCustomerSearch = staffRead('customer-search', async (params) => ({
  customers: await searchCustomers(params.get('q') || ''),
}));
