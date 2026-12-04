import { Engine } from './db/engine';
import { isReadOnly } from './db/statements';
import { QueryCancelledError, UnsupportedFileError, type RunHandle } from './db/types';
import { HistoryStore } from './history/store';
import { exportResult, type ExportFormat } from './export/exporter';
import { createEditor, type EditorApi } from './ui/editor';
import { ResultGrid } from './ui/grid';
import { renderSidebar } from './ui/sidebar';
import { showToast } from './ui/toast';
import { Toolbar } from './ui/toolbar';

export const PAGE_SIZE = 100_000;
const FORCE_STOP_AFTER_MS = 3000;

export interface App {
  engine: Engine;
  editor: EditorApi;
}

interface Current {
  handle: RunHandle;
  count: number;
  done: boolean;
  firstMs: number;
  totalMs: number;
  /** The stream was ended early (export or cancel) after `count` rows. */
  closed?: boolean;
}

const rowsWritten = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'row' : 'rows'} written`;
const rowsText = (count: number, done: boolean) => `${count.toLocaleString()}${done ? '' : '+'} ${count === 1 && done ? 'row' : 'rows'}`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, id?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (id) node.id = id;
  return node;
}

export async function startApp(root: HTMLElement): Promise<App> {
  const sidebarEl = el('aside', 'sidebar');
  const sidebarHead = el('div', 'sidebar-head');
  const sidebarBody = el('div', 'sidebar-body');
  const openBtn = el('button', 'open', 'open-file');
  openBtn.textContent = '+ Open file';
  sidebarHead.append(Object.assign(el('span', 'brand'), { textContent: 'DuckDB Viewer' }), openBtn);
  sidebarEl.append(sidebarHead, sidebarBody);

  const editorEl = el('div', 'editor');
  const bar = el('div', 'toolbar');
  const errorHost = el('div', 'error-host');
  const resultsEl = el('div', 'results');
  const footer = el('div', 'results-footer');
  const overlay = el('div', 'drop-overlay');
  overlay.textContent = 'Drop files to query them';
  const work = el('main', 'workbench');
  work.append(editorEl, bar, errorHost, resultsEl, footer);
  root.append(sidebarEl, work, overlay);
  root.classList.add('layout');

  const [engine, history] = await Promise.all([Engine.create(), HistoryStore.open().catch(() => null)]);
  if (!history) showToast('Query history is unavailable (browser storage is blocked).', 'error');
  let historyWarned = false;
  async function remember(entry: { sql: string; at: number; rows: number | null; ms: number }): Promise<void> {
    try {
      await history?.add(entry);
    } catch (err) {
      if (!historyWarned) showToast(`Query history could not be saved: ${(err as Error).message}`, 'error');
      historyWarned = true;
    }
  }
  const grid = new ResultGrid(resultsEl);
  let current: Current | null = null;
  let lastRun: { statement: string; readOnly: boolean } | null = null;
  let exportAbort: AbortController | null = null;

  const editor = createEditor(editorEl, { onRun: (sql) => void runQuery(sql) });

  const toolbar = new Toolbar(bar, errorHost, footer, {
    onRun: () => void runQuery(editor.getText()),
    onCancel: () => void cancel(),
    onForceStop: () => void forceStop(),
    onExport: (format) => void runExport(format),
    onCancelExport: () => exportAbort?.abort(),
    onLoadMore: () => void loadMore(),
  });

  async function refresh(): Promise<void> {
    const [tables, entries] = await Promise.all([engine.catalog(), history ? history.list().catch(() => []) : []]);
    editor.setSchema(tables);
    renderSidebar(sidebarBody, {
      tables,
      history: entries,
      onInsert: (name) => editor.insertAtCursor(name),
      onRemove: (view) => void engine.removeFile(view).then(refresh, (e) => showToast(String(e.message ?? e), 'error')),
      onPickHistory: (sql) => editor.setText(sql),
    });
  }

  function renderStatus(): void {
    if (!current) return;
    if (current.handle.columns.length === 0) return toolbar.setStatus('OK · 0 rows');
    const shown = current.closed ? `${rowsText(current.count, true)} shown · stream closed` : rowsText(current.count, current.done);
    toolbar.setStatus(`${shown} · first ${Math.round(current.firstMs)} ms · total ${Math.round(current.totalMs)} ms`);
  }

  let forceTimer = 0;
  let restarting = false;

  async function cancel(): Promise<void> {
    toolbar.cancel.disabled = true;
    toolbar.setStatus('Cancelling…');
    clearTimeout(forceTimer);
    forceTimer = window.setTimeout(() => {
      if (toolbar.run.disabled) toolbar.setState('force-available');
    }, FORCE_STOP_AFTER_MS);
    await engine.cancel();
  }

  async function forceStop(): Promise<void> {
    clearTimeout(forceTimer);
    restarting = true;
    toolbar.setState('running');
    toolbar.cancel.disabled = true;
    toolbar.setStatus('Restarting engine…');
    try {
      await engine.forceRestart();
      showToast('DuckDB was restarted. Your files were re-opened; Tables created with SQL were lost.', 'info', 8000);
      toolbar.setStatus('Cancelled');
      await refresh();
    } catch (err) {
      toolbar.setStatus('Engine restart failed');
      showToast(`Restarting DuckDB failed: ${(err as Error).message}. Reload the page.`, 'error', 60_000);
    } finally {
      restarting = false;
      toolbar.setState('idle');
    }
  }

  async function runQuery(sql: string): Promise<void> {
    if (engine.busy || toolbar.run.disabled) return;
    clearTimeout(forceTimer);
    toolbar.setState('running');
    toolbar.showError(null);
    toolbar.showLoadMore(false);
    const started = performance.now();
    try {
      const handle = await engine.run(sql);
      const page = await handle.fetch(PAGE_SIZE);
      current = { handle, count: page.rows.length, done: page.done, firstMs: handle.firstResultMs, totalMs: performance.now() - started };
      grid.setResult(handle.columns, page.rows);
      renderStatus();
      toolbar.showLoadMore(!page.done);
      const exportable = handle.columns.length > 0 && isReadOnly(handle.lastStatement);
      lastRun = { statement: handle.lastStatement, readOnly: exportable };
      toolbar.setExportEnabled(exportable, 'Export needs a read-only final statement (SELECT, WITH, FROM, …)');
      await remember({ sql: sql.trim(), at: Date.now(), rows: page.done ? page.rows.length : null, ms: current.totalMs });
    } catch (err) {
      current = null;
      lastRun = null;
      grid.clear();
      const cancelled = err instanceof QueryCancelledError;
      toolbar.setStatus(cancelled ? 'Cancelled' : '');
      toolbar.showError(cancelled ? null : err instanceof Error ? err.message : String(err));
      toolbar.setExportEnabled(false, 'Export needs a successful read-only query');
    } finally {
      clearTimeout(forceTimer);
      if (!restarting) {
        toolbar.setState('idle');
        await refresh();
      }
    }
  }

  async function runExport(format: ExportFormat): Promise<void> {
    if (!lastRun?.readOnly || exportAbort) return;
    const abort = (exportAbort = new AbortController());
    if (current && !current.done) {
      // Export runs on the query connection (to see temp tables and variables), which ends the grid's stream.
      current.done = true;
      current.closed = true;
      toolbar.showLoadMore(false);
      renderStatus();
    }
    toolbar.run.disabled = true;
    toolbar.setExporting(true);
    toolbar.setExportStatus('Exporting…');
    try {
      const rows = await exportResult(engine, lastRun.statement, format, {
        onProgress: (n) => toolbar.setExportStatus(rowsWritten(n)),
        onWarning: (msg) => showToast(msg),
        signal: abort.signal,
      });
      toolbar.setExportStatus(rows === null ? '' : rowsWritten(rows));
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') toolbar.setExportStatus('Export cancelled');
      else {
        toolbar.setExportStatus('');
        const hint = 'showSaveFilePicker' in window ? '' : ' For large exports use Chrome.';
        showToast(`Export failed: ${err instanceof Error ? err.message : String(err)}.${hint}`, 'error', 10_000);
      }
    } finally {
      exportAbort = null;
      toolbar.setExporting(false);
      if (!restarting) toolbar.run.disabled = false;
    }
  }

  async function loadMore(): Promise<void> {
    if (!current || current.done || toolbar.run.disabled) return;
    toolbar.loadMore.disabled = true;
    toolbar.setState('running');
    try {
      const page = await current.handle.fetch(PAGE_SIZE);
      grid.appendRows(page.rows);
      current.count += page.rows.length;
      current.done = page.done;
      renderStatus();
      toolbar.showLoadMore(!page.done);
    } catch (err) {
      if (err instanceof QueryCancelledError) {
        current.done = true;
        current.closed = true;
        toolbar.showLoadMore(false);
      } else toolbar.showError(err instanceof Error ? err.message : String(err));
    } finally {
      toolbar.loadMore.disabled = false;
      if (!restarting) {
        toolbar.setState('idle');
        renderStatus();
      }
    }
  }

  async function addFiles(files: Iterable<File>): Promise<void> {
    for (const file of files) {
      try {
        await engine.addFile(file);
      } catch (err) {
        showToast(err instanceof UnsupportedFileError ? err.message : `Could not open ${file.name}: ${(err as Error).message}`, 'error');
      }
    }
    await refresh();
  }

  const input = document.getElementById('file-input') as HTMLInputElement;
  openBtn.onclick = () => input.click();
  input.onchange = () => {
    if (input.files) void addFiles([...input.files]);
    input.value = '';
  };

  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    dragDepth++;
    overlay.classList.add('visible');
  });
  document.addEventListener('dragleave', () => {
    if (--dragDepth <= 0) overlay.classList.remove('visible');
  });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay.classList.remove('visible');
    if (e.dataTransfer?.files.length) void addFiles([...e.dataTransfer.files]);
  });

  await refresh();
  editor.focus();
  return { engine, editor };
}
