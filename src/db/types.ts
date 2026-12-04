export type SupportedExt = 'csv' | 'tsv' | 'parquet' | 'json' | 'ndjson' | 'jsonl';

export interface FileEntry {
  file: File;
  viewName: string;
  ext: SupportedExt;
}

/** `type` is the DuckDB type string, e.g. `DOUBLE`, `BIGINT[]`. */
export interface ColumnInfo {
  name: string;
  type: string;
}

export interface CatalogTable {
  name: string;
  kind: 'table' | 'view';
  fromFile: boolean;
  columns: ColumnInfo[];
}

/** Rows are positional arrays, aligned with `RunHandle.columns`. */
export interface Page {
  rows: unknown[][];
  done: boolean;
}

export interface RunHandle {
  /** Empty when the last statement returns no result set. */
  columns: ColumnInfo[];
  lastStatement: string;
  /** Milliseconds from submit to the first result batch. */
  firstResultMs: number;
  fetch(maxRows: number): Promise<Page>;
}

export class UnsupportedFileError extends Error {
  override name = 'UnsupportedFileError';
}

export class QueryCancelledError extends Error {
  override name = 'QueryCancelledError';
}
