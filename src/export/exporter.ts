import type { Engine } from '../db/engine';
import { batchToCsv } from './csv';

export type ExportFormat = 'csv' | 'parquet';

export interface ExportOptions {
  onProgress(rowsWritten: number): void;
  onWarning(message: string): void;
  signal: AbortSignal;
}

const PAGE = 100_000;
const PICKER_TYPES: Record<ExportFormat, FilePickerAcceptType> = {
  csv: { description: 'CSV', accept: { 'text/csv': ['.csv'] } },
  parquet: { description: 'Parquet', accept: { 'application/vnd.apache.parquet': ['.parquet'] } },
};

interface FilePickerAcceptType {
  description: string;
  accept: Record<string, string[]>;
}
type SavePicker = (opts: { suggestedName: string; types: FilePickerAcceptType[] }) => Promise<FileSystemFileHandle>;

const abortError = () => new DOMException('Export cancelled', 'AbortError');

/**
 * Exports the full result of `stmt`. Returns rows written, or `null` if the user
 * dismissed the save dialog. Throws an AbortError DOMException when `signal` aborts.
 *
 * - Browsers with `showSaveFilePicker` (Chromium): CSV streams page by page to disk;
 *   Parquet is built in memory (DuckDB-WASM can't COPY to a file handle) and then written.
 * - Others: built in memory and downloaded as `result.<ext>`.
 */
export async function exportResult(engine: Engine, stmt: string, format: ExportFormat, o: ExportOptions): Promise<number | null> {
  const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (!picker) {
    const { bytes, rows } = await engine.copyToBuffer(stmt, format);
    if (o.signal.aborted) throw abortError();
    download(bytes, `result.${format}`);
    o.onProgress(rows);
    return rows;
  }

  let handle: FileSystemFileHandle;
  try {
    handle = await picker({ suggestedName: `result.${format}`, types: [PICKER_TYPES[format]] });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    throw err;
  }
  const writable = await handle.createWritable();
  try {
    let rows: number;
    if (format === 'parquet') {
      o.onWarning('Large Parquet exports may run out of memory (built in memory before writing).');
      const out = await engine.copyToBuffer(stmt, format);
      if (o.signal.aborted) throw abortError();
      await writable.write(out.bytes as Uint8Array<ArrayBuffer>);
      rows = out.rows;
    } else {
      rows = await streamCsv(engine, stmt, writable, o);
    }
    await writable.close();
    o.onProgress(rows);
    return rows;
  } catch (err) {
    await writable.abort().catch(() => undefined);
    throw err;
  }
}

async function streamCsv(engine: Engine, stmt: string, writable: FileSystemWritableFileStream, o: ExportOptions): Promise<number> {
  const result = await engine.streamExport(stmt);
  let rows = 0;
  let header = true;
  for (;;) {
    if (o.signal.aborted) throw abortError();
    const page = await result.fetch(PAGE);
    await writable.write(batchToCsv(result.columns, page.rows, header));
    header = false;
    rows += page.rows.length;
    o.onProgress(rows);
    if (page.done) return rows;
  }
}

function download(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
