/**
 * CSV for Excel (Czech locale): UTF-8 with BOM, ";" separator, decimal comma, CRLF (D-124).
 *
 * Text that a spreadsheet would read as a formula (`= + - @`, a tab or CR first) gets an apostrophe in
 * front, so a name from a script or a budget line never runs as a formula when the file is opened
 * (CSV / formula injection). Numbers stay numbers (a negative amount is not text).
 */
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(v: string | number): string {
  let s: string;
  if (typeof v === 'number') s = Number.isFinite(v) ? String(v).replace('.', ',') : '';
  else s = FORMULA_START.test(v) ? `'${v}` : v;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows → the file's text (with the BOM Excel needs to read UTF-8). */
export function toCsv(rows: (string | number)[][]): string {
  return '\uFEFF' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
}
