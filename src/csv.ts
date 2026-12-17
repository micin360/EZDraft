/**
 * CSV for Excel (Czech locale): UTF-8 with BOM, ";" separator, decimal comma, CRLF (D-124).
 *
 * Text that a spreadsheet would read as a formula gets an apostrophe in front, so a name from a script or
 * a budget line never runs as a formula when the file is opened (CSV / formula injection): `= + - @` and
 * their full-width forms, also after spaces, and a tab / CR / LF first. Opened with another list separator
 * (",", a tab) the cell may split: a cell with one is quoted, and `=` / `@` right after it gets the
 * apostrophe too. Numbers stay numbers (a negative amount is not text).
 */
const FORMULA_START = /^(?:[\s\u00A0\u3000]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|[\t\r\n])/;
const FORMULA_INSIDE = /([,;\t][\s\u00A0\u3000]*)([=@\uFF1D\uFF20])/g;

export function csvCell(v: string | number): string {
  let s: string;
  // Own numbers: a decimal comma is no separator in the file's format – never quoted (read as a number).
  if (typeof v === 'number') return Number.isFinite(v) ? String(v).replace('.', ',') : '';
  {
    s = v.replace(FORMULA_INSIDE, "$1'$2");
    if (FORMULA_START.test(s)) s = `'${s}`;
  }
  return /[";,\t\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows → the file's text (with the BOM Excel needs to read UTF-8). */
export function toCsv(rows: (string | number)[][]): string {
  return '\uFEFF' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
}
