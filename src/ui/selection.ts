import type { ColumnInfo } from '../db/types';
import { NUMERIC, valueText } from './format';

export interface CellPos {
  r: number;
  c: number;
}

/** Inclusive cell rectangle. */
export interface CellRange {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

export interface SelectionStats {
  /** Non-NULL cells (Excel's "Count"). */
  count: number;
  numericCount: number;
  sum: number;
  avg: number | null;
  min: number | null;
  max: number | null;
}

export function normalize(a: CellPos, b: CellPos): CellRange {
  return { r0: Math.min(a.r, b.r), c0: Math.min(a.c, b.c), r1: Math.max(a.r, b.r), c1: Math.max(a.c, b.c) };
}

export function selectionStats(rows: unknown[][], columns: ColumnInfo[], range: CellRange): SelectionStats {
  let count = 0;
  let numericCount = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  const numeric = columns.map((c) => NUMERIC.test(c.type));
  for (let r = range.r0; r <= range.r1; r++) {
    const row = rows[r];
    if (!row) continue;
    for (let c = range.c0; c <= range.c1; c++) {
      const v = row[c];
      if (v === null || v === undefined) continue;
      count++;
      if (!numeric[c]) continue;
      const n = Number(valueText(v, columns[c].type, null));
      if (!Number.isFinite(n)) continue;
      numericCount++;
      sum += n;
      if (n < min) min = n;
      if (n > max) max = n;
    }
  }
  return numericCount
    ? { count, numericCount, sum, avg: sum / numericCount, min, max }
    : { count, numericCount, sum: 0, avg: null, min: null, max: null };
}

/** Tab-separated text that pastes into Excel / Sheets as cells. NULL becomes an empty cell. */
export function selectionTsv(rows: unknown[][], columns: ColumnInfo[], range: CellRange, withHeader = false): string {
  const lines: string[] = [];
  if (withHeader) lines.push(columns.slice(range.c0, range.c1 + 1).map((c) => quote(c.name)).join('\t'));
  for (let r = range.r0; r <= range.r1; r++) {
    const row = rows[r];
    if (!row) continue;
    const cells: string[] = [];
    for (let c = range.c0; c <= range.c1; c++) {
      const v = row[c];
      cells.push(v === null || v === undefined ? '' : quote(valueText(v, columns[c].type, null)));
    }
    lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

function quote(text: string): string {
  return /[\t\n\r"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The statement re-run sorted by one result column (1-based position, so duplicate names are fine). */
export function sortedSql(statement: string, column: number, dir: 'asc' | 'desc'): string {
  return `SELECT * FROM (\n${statement}\n) ORDER BY ${column + 1} ${dir.toUpperCase()} NULLS LAST`;
}
