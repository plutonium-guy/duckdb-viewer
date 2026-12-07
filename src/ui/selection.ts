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
  // Decimal values may arrive unscaled, so they always go through their text form.
  const decimal = columns.map((c) => c.type.startsWith('DECIMAL'));
  for (let r = range.r0; r <= range.r1; r++) {
    const row = rows[r];
    if (!row) continue;
    for (let c = range.c0; c <= range.c1; c++) {
      const v = row[c];
      if (v === null || v === undefined) continue;
      count++;
      if (!numeric[c]) continue;
      // Fast paths for plain numbers; decimals and others go through their text form.
      const n = decimal[c] ? Number(valueText(v, columns[c].type, null)) : typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : Number(valueText(v, columns[c].type, null));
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

export interface ViewState {
  sort: { column: number; dir: 'asc' | 'desc' } | null;
  /** Case-insensitive text matched against every column. */
  filter: string;
}

const lit = (text: string) => `'${text.replace(/'/g, "''")}'`;

/**
 * The final statement re-run with the grid's filter and sort applied by DuckDB, so they cover the
 * whole result rather than only the loaded rows. Sort is by 1-based position (duplicate names are fine).
 */
export function viewSql(statement: string, view: ViewState): string {
  const filter = view.filter.trim();
  if (!filter && !view.sort) return statement;
  let sql = `SELECT * FROM (\n${statement}\n)`;
  if (filter) sql += ` WHERE contains(lower(concat_ws(chr(31), *COLUMNS(*))), lower(${lit(filter)}))`;
  if (view.sort) sql += ` ORDER BY ${view.sort.column + 1} ${view.sort.dir.toUpperCase()} NULLS LAST`;
  return sql;
}

/**
 * One-row profile of result column `column`: total, non_null, distinct_values, min, max, and `top`
 * (up to 5 most common values, encoded as value \x1f count, joined by \x1e).
 */
export function profileSql(statement: string, column: number): string {
  const names = Array.from({ length: column + 1 }, (_, i) => `__c${i}`).join(', ');
  const c = `__c${column}`;
  return `WITH __s AS (SELECT * FROM (\n${statement}\n) AS __p(${names}))
SELECT count(*) AS total, count(${c}) AS non_null, count(DISTINCT ${c}) AS distinct_values,
  min(${c})::VARCHAR AS min, max(${c})::VARCHAR AS max,
  (SELECT string_agg(coalesce(v, 'NULL') || chr(31) || n, chr(30) ORDER BY n DESC, v)
     FROM (SELECT ${c}::VARCHAR AS v, count(*) AS n FROM __s GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 5)) AS top
FROM __s`;
}

export interface ColumnProfile {
  total: number;
  nonNull: number;
  distinct: number;
  min: string | null;
  max: string | null;
  top: { value: string; count: number }[];
}

export function parseProfile(row: unknown[]): ColumnProfile {
  const top = typeof row[5] === 'string' && row[5] ? row[5].split('\x1e').map((pair) => {
    const i = pair.lastIndexOf('\x1f');
    return { value: pair.slice(0, i), count: Number(pair.slice(i + 1)) };
  }) : [];
  const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
  return { total: Number(row[0]), nonNull: Number(row[1]), distinct: Number(row[2]), min: str(row[3]), max: str(row[4]), top };
}
