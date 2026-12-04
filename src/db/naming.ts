import type { SupportedExt } from './types';

const SUPPORTED: readonly SupportedExt[] = ['csv', 'tsv', 'parquet', 'json', 'ndjson', 'jsonl'];
const RESERVED = new Set(['select', 'from', 'where', 'table', 'view', 'order', 'group', 'limit', 'join', 'on', 'as']);

export function extOf(fileName: string): SupportedExt | null {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = fileName.slice(dot + 1).toLowerCase();
  return (SUPPORTED as readonly string[]).includes(ext) ? (ext as SupportedExt) : null;
}

/** A valid, unique SQL identifier derived from the file's base name. */
export function viewNameFor(fileName: string, taken: ReadonlySet<string>): string {
  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  let name = base.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (name === '') name = 't';
  if (/^[0-9]/.test(name) || RESERVED.has(name)) name = `t_${name}`;
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) {
    const candidate = `${name}_${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function readerSql(ext: SupportedExt, registeredName: string): string {
  const lit = `'${registeredName.replace(/'/g, "''")}'`;
  switch (ext) {
    case 'csv':
      return `read_csv_auto(${lit})`;
    case 'tsv':
      return `read_csv_auto(${lit}, delim='\\t')`;
    case 'parquet':
      return `read_parquet(${lit})`;
    case 'json':
    case 'ndjson':
    case 'jsonl':
      return `read_json_auto(${lit})`;
  }
}
