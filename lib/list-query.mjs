/** Shared pieces for the staff list queries: search clause, limits, store date. */

import { nowInTz } from './slots.mjs';

export const STORE_TZ = 'America/New_York';
export const DEFAULT_LIST_LIMIT = 200;
export const MAX_LIST_LIMIT = 5000;

export function storeToday(now = new Date()) {
  return nowInTz(STORE_TZ, now).date;
}

export function clampLimit(limit) {
  return Math.max(1, Math.min(MAX_LIST_LIMIT, Number(limit) || DEFAULT_LIST_LIMIT));
}

function likeArg(text) {
  return `%${text.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
}

function phoneDigits(query) {
  if (!/^[\d\s().+-]+$/.test(query)) return '';
  const digits = query.replace(/\D/g, '');
  const local = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return local.length >= 3 ? local : '';
}

export function phoneDigitsSql(expr) {
  return `REPLACE(REPLACE(REPLACE(REPLACE(${expr}, '(', ''), ')', ''), '-', ''), ' ', '')`;
}

/**
 * Every word must match at least one text column ("maria lopez" finds first
 * name Maria, last name Lopez). A query that looks like a phone number also
 * matches the phone column by digits, whatever punctuation was typed.
 * Column expressions are fixed strings from our own code, never user input.
 * @returns {{ sql: string, args: string[] } | null}
 */
export function searchClause(search, { text, phone }) {
  const query = typeof search === 'string' ? search.trim().slice(0, 100) : '';
  if (!query) return null;

  const words = query.split(/\s+/);
  const wordSql = `(${text.map((col) => `LOWER(${col}) LIKE ? ESCAPE '\\'`).join(' OR ')})`;
  const textSql = words.map(() => wordSql).join(' AND ');
  const textArgs = words.flatMap((w) => text.map(() => likeArg(w)));

  const digits = phoneDigits(query);
  if (!digits) return { sql: `(${textSql})`, args: textArgs };
  return {
    sql: `((${textSql}) OR ${phoneDigitsSql(phone)} LIKE ?)`,
    args: [...textArgs, `%${digits}%`],
  };
}
