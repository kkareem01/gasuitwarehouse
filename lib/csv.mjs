/** One CSV writer for every staff export. */

const FORMULA_START = /^[=+\-@\t\r]/;

function cell(value) {
  const raw = value == null ? '' : String(value);
  // Customers type names and notes on public forms. A leading = + - @ would run
  // as a formula when staff open the file in Excel or Sheets, so defuse it.
  const safe = FORMULA_START.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** @param {string[]} headers @param {Array<Array<unknown>>} rows */
export function toCsv(headers, rows) {
  return [headers, ...rows].map((row) => row.map(cell).join(',')).join('\r\n');
}
