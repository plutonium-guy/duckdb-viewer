import type { ColumnInfo } from '../db/types';
import { valueText } from '../ui/format';

const NEEDS_QUOTES = /[",\n\r]/;

function field(text: string): string {
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180 CSV (comma, `\n` line ends). NULL becomes an empty field; numbers are not grouped. */
export function batchToCsv(columns: ColumnInfo[], rows: unknown[][], withHeader: boolean): string {
  let out = withHeader ? `${columns.map((c) => field(c.name)).join(',')}\n` : '';
  for (const row of rows) {
    out += `${columns.map((c, i) => (row[i] === null || row[i] === undefined ? '' : field(valueText(row[i], c.type, null)))).join(',')}\n`;
  }
  return out;
}
