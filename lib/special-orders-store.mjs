/**
 * SQL-backed repository for the staff "Special Orders" feature.
 *
 * Kept separate from lib/store.mjs (which is already large) so the
 * special-order surface area is self-contained and easy to evolve.
 */

import { getDb } from './db.mjs';
import { clampLimit, searchClause } from './list-query.mjs';
import { noticeStatusArgs, noticeStatusSql } from './notice-status.mjs';

export const VALID_ORDER_STATUSES = ['pending', 'ordered', 'arrived', 'picked_up'];
export const VALID_ITEM_TYPES = ['suit', 'shirt', 'shoes', 'accessory', 'other'];

export function rowToSpecialOrder(r) {
  return {
    id: r.id,
    firstName: r.first_name ?? '',
    lastName: r.last_name ?? '',
    phone: r.phone ?? '',
    email: r.email ?? '',
    itemType: r.item_type,
    color: r.color ?? '',
    size: r.size ?? '',
    description: r.description ?? '',
    additionalNotes: r.additional_notes ?? '',
    needByDate: r.need_by_date ?? '',
    orderStatus: r.order_status,
    arrivalNoticeStatus: r.arrival_notice_status,
    arrivalNoticeSentAt: r.arrival_notice_sent_at,
    orderedAt: r.ordered_at,
    arrivedAt: r.arrived_at,
    pickedUpAt: r.picked_up_at,
    createdAt: r.created_at,
  };
}

export async function createSpecialOrder(record, idGenerator) {
  const db = getDb();
  const order = {
    ...record,
    id: idGenerator(),
    createdAt: new Date().toISOString(),
  };

  await db.execute({
    sql: `INSERT INTO special_orders (
      id, first_name, last_name, phone, email,
      item_type, color, size, description, additional_notes, need_by_date,
      order_status, arrival_notice_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      order.id,
      order.firstName ?? '',
      order.lastName ?? '',
      order.phone ?? '',
      order.email ?? '',
      order.itemType,
      order.color ?? '',
      order.size ?? '',
      order.description ?? '',
      order.additionalNotes ?? '',
      order.needByDate ?? '',
      'pending',
      'pending',
      order.createdAt,
    ],
  });
  return { ok: true, order };
}

export const ORDER_SEARCH = {
  text: ['first_name', 'last_name', 'email', 'description', 'color', 'size', 'item_type', 'id'],
  phone: 'phone',
};

/**
 * List special orders for the staff dashboard.
 * @param {object} opts
 * @param {string} [opts.status]  - filter by order_status: 'pending'|'ordered'|'arrived'|'picked_up'|'all'
 * @param {string} [opts.search]  - case-insensitive substring across name/email/phone/description
 * @param {number} [opts.limit]   - max rows (default 200)
 */
export async function listSpecialOrders({ status, search, limit = 200 } = {}) {
  const db = getDb();
  const where = [];
  const args = [];

  if (status && status !== 'all') {
    where.push('order_status = ?');
    args.push(status);
  }

  const match = searchClause(search, ORDER_SEARCH);
  if (match) {
    where.push(match.sql);
    args.push(...match.args);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  // Picked-up orders last. Before them, orders without a need-by date follow
  // the dated ones; otherwise oldest need-by first, then newest created.
  const sql = `SELECT * FROM special_orders ${whereSql}
    ORDER BY
      CASE WHEN order_status = 'picked_up' THEN 2 WHEN need_by_date = '' THEN 1 ELSE 0 END ASC,
      CASE WHEN order_status != 'picked_up' THEN need_by_date END ASC,
      created_at DESC
    LIMIT ?`;
  args.push(clampLimit(limit));

  const result = await db.execute({ sql, args });
  return result.rows.map(rowToSpecialOrder);
}

export async function findSpecialOrderById(id) {
  const db = getDb();
  const rs = await db.execute({
    sql: 'SELECT * FROM special_orders WHERE id = ? LIMIT 1',
    args: [id],
  });
  if (rs.rows.length === 0) return null;
  return rowToSpecialOrder(rs.rows[0]);
}

/**
 * Update order_status. Stamps the matching transition timestamp the first time
 * the order enters each terminal state (ordered_at / arrived_at / picked_up_at).
 * Existing timestamps are preserved across re-entry so we keep the original
 * transition time as a stable audit trail.
 * @param {boolean} [opts.undo] staff took back a mis-tap: drop the time that
 *   mis-tap recorded, and keep the arrival notice (see noticeStatusSql)
 */
export async function updateSpecialOrderStatus(id, status, { undo = false } = {}) {
  if (!VALID_ORDER_STATUSES.includes(status)) {
    return { ok: false, error: 'INVALID_STATUS' };
  }
  const db = getDb();
  const now = new Date().toISOString();

  const existing = await findSpecialOrderById(id);
  if (!existing) return { ok: false, error: 'NOT_FOUND' };

  const step = VALID_ORDER_STATUSES.indexOf(status);
  const undone = undo && step < VALID_ORDER_STATUSES.indexOf(existing.orderStatus) ? existing.orderStatus : '';
  const stampFor = (stage, before) => (stage === undone ? null : before || (stage === status ? now : null));

  const result = await db.execute({
    sql: `UPDATE special_orders
            SET order_status = ?, ordered_at = ?, arrived_at = ?, picked_up_at = ?,
                arrival_notice_status = ${noticeStatusSql('arrival_notice_status')}
          WHERE id = ?`,
    args: [
      status,
      stampFor('ordered', existing.orderedAt),
      stampFor('arrived', existing.arrivedAt),
      stampFor('picked_up', existing.pickedUpAt),
      ...noticeStatusArgs(status, { ready: 'arrived', undo }),
      id,
    ],
  });
  if (result.rowsAffected === 0) return { ok: false, error: 'NOT_FOUND' };
  return { ok: true };
}

const EDITABLE_COLUMNS = {
  firstName:       'first_name',
  lastName:        'last_name',
  phone:           'phone',
  email:           'email',
  itemType:        'item_type',
  color:           'color',
  size:            'size',
  description:     'description',
  additionalNotes: 'additional_notes',
  needByDate:      'need_by_date',
};

export async function updateSpecialOrderFields(id, fields) {
  const sets = [];
  const args = [];
  for (const [key, col] of Object.entries(EDITABLE_COLUMNS)) {
    if (fields[key] === undefined) continue;
    sets.push(`${col} = ?`);
    args.push(fields[key]);
  }
  if (sets.length === 0) return { ok: false, error: 'NO_FIELDS' };
  args.push(id);
  const db = getDb();
  const result = await db.execute({
    sql: `UPDATE special_orders SET ${sets.join(', ')} WHERE id = ?`,
    args,
  });
  if (result.rowsAffected === 0) return { ok: false, error: 'NOT_FOUND' };
  return { ok: true };
}

export async function deleteSpecialOrder(id) {
  const db = getDb();
  const result = await db.execute({
    sql: 'DELETE FROM special_orders WHERE id = ?',
    args: [id],
  });
  if (result.rowsAffected === 0) return { ok: false, error: 'NOT_FOUND' };
  return { ok: true };
}

export async function markSpecialOrderArrivalNoticeSent(id, { status = 'sent', sentAt } = {}) {
  const db = getDb();
  const result = await db.execute({
    sql: 'UPDATE special_orders SET arrival_notice_status = ?, arrival_notice_sent_at = ? WHERE id = ?',
    args: [status, sentAt ?? new Date().toISOString(), id],
  });
  if (result.rowsAffected === 0) return { ok: false, error: 'NOT_FOUND' };
  return { ok: true };
}
