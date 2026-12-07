import { Engine } from './db/engine';
import { isReadOnly } from './db/statements';
import { QueryCancelledError, UnsupportedFileError, type RunHandle } from './db/types';
import { HistoryStore } from './history/store';
import { exportResult, type ExportFormat } from './export/exporter';
import { createEditor, type EditorApi } from './ui/editor';
import { ResultGrid, type SortDir } from './ui/grid';
import { icon } from './ui/icons';
import { parseProfile, profileSql, viewSql, type SelectionStats, type ViewState } from './ui/selection';
import { initTheme } from './ui/theme';
import { renderSidebar } from './ui/sidebar';
import { showToast } from './ui/toast';
import { Toolbar } from './ui/toolbar';

export const PAGE_SIZE = 100_000;
const FORCE_STOP_AFTER_MS = 3000;

export interface App {
  engine: Engine;
  editor: EditorApi;
  grid: ResultGrid;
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
const statNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });

function selectionText(rows: number, cols: number, s: SelectionStats): string {
  const parts = [`${rows.toLocaleString()} × ${cols.toLocaleString()}`];
  if (s.numericCount > 0) {
    parts.push(`Average ${statNumber.format(s.avg!)}`, `Count ${s.count.toLocaleString()}`, `Sum ${statNumber.format(s.sum)}`, `Min ${statNumber.format(s.min!)}`, `Max ${statNumber.format(s.max!)}`);
  } else parts.push(`Count ${s.count.toLocaleString()}`);
  return parts.join('   ');
}

const rowsText = (count: number, done: boolean) => `${count.toLocaleString()}${done ? '' : '+'} ${count === 1 && done ? 'row' : 'rows'}`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, id?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (id) node.id = id;
  return node;
}

export async function startApp(root: HTMLElement): Promise<App> {
  // Boot DuckDB while the UI is built; the editor is usable before the engine is ready.
  const booting = Promise.all([Engine.create(), HistoryStore.open().catch(() => null)]);
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => (markReady = resolve));
  const sidebarEl = el('aside', 'sidebar');
  const sidebarHead = el('div', 'sidebar-head');
  const sidebarBody = el('div', 'sidebar-body');
  const sidebarFoot = el('div', 'sidebar-foot');
  const brand = el('h1', 'brand');
  brand.innerHTML = `<span class="logo">${icon('db', 18)}</span><span><b>DuckDB</b> Viewer</span>`;
  const openBtn = el('button', 'open-files', 'open-file');
  openBtn.innerHTML = `${icon('plus', 14)}<span>Open files</span>`;
  openBtn.title = 'Open CSV, TSV, Parquet or JSON files';
  sidebarHead.append(brand, openBtn);
  const themeBtn = el('button', 'theme-toggle ghost', 'theme-toggle');
  initTheme(themeBtn);
  const privacy = el('span', 'privacy');
  privacy.textContent = 'Runs locally · files never leave this device';
  const about = el('a', 'about-link');
  about.href = 'about/';
  about.textContent = 'About';
  sidebarFoot.append(privacy, about, themeBtn);
  sidebarEl.append(sidebarHead, sidebarBody, sidebarFoot);

  const editorPane = el('section', 'pane editor-pane');
  const editorHead = el('div', 'pane-head');
  const runBar = el('div', 'run-bar');
  editorHead.append(Object.assign(el('span', 'pane-title'), { textContent: 'Query' }), el('span', 'spacer'), runBar);
  const editorEl = el('div', 'editor');
  editorPane.append(editorHead, editorEl);

  const splitter = el('div', 'splitter');
  splitter.title = 'Drag to resize';

  const resultsPane = el('section', 'pane results-pane');
  const resultsHead = el('div', 'pane-head');
  const resultBar = el('div', 'result-bar');
  const filterBox = el('label', 'filter-box');
  const filterInput = el('input', 'filter', 'filter');
  filterInput.type = 'search';
  filterInput.placeholder = 'Filter rows…';
  filterInput.title = 'Show rows where any column contains this text (runs in DuckDB over the full result)';
  filterInput.disabled = true;
  filterBox.innerHTML = icon('search', 13);
  filterBox.append(filterInput);
  const maximizeBtn = el('button', 'ghost', 'maximize');
  resultsHead.append(Object.assign(el('span', 'pane-title'), { textContent: 'Results' }), filterBox, resultBar, maximizeBtn);
  const errorHost = el('div', 'error-host');
  const resultsEl = el('div', 'results');
  const footer = el('div', 'results-footer');
  const loadMoreHost = el('div', 'load-more-host');
  const selectionInfo = el('span', 'selection-info', 'selection-stats');
  const hint = el('span', 'hint');
  hint.textContent = 'Click or drag to select · ⇧ extends · ⌘/Ctrl+C copies (⇧ adds headers)';
  footer.append(loadMoreHost, hint, el('span', 'spacer'), selectionInfo);
  resultsPane.append(resultsHead, errorHost, resultsEl, footer);

  const overlay = el('div', 'drop-overlay');
  overlay.innerHTML = `<div class="drop-card">${icon('file', 36)}<div>Drop files to query them</div><small>CSV · TSV · Parquet · JSON · NDJSON</small></div>`;
  const work = el('main', 'workbench');
  work.append(editorPane, splitter, resultsPane);
  root.append(sidebarEl, work, overlay);
  root.classList.add('layout');
  setupSplitter(splitter, work);
  const syncMaximize = () => {
    const on = work.classList.contains('maximized');
    maximizeBtn.innerHTML = icon(on ? 'minimize' : 'maximize', 15);
    maximizeBtn.title = on ? 'Show the editor' : 'Maximize results';
  };
  maximizeBtn.onclick = () => {
    work.classList.toggle('maximized');
    syncMaximize();
  };
  syncMaximize();

  const grid = new ResultGrid(resultsEl, {
    onSort: (column) => void sortBy(column),
    onProfile: (column, anchor) => void profile(column, anchor),
    onSelect: (info) => {
      hint.hidden = info !== null;
      selectionInfo.textContent = info ? selectionText(info.range.r1 - info.range.r0 + 1, info.range.c1 - info.range.c0 + 1, info.stats) : '';
    },
    onNotice: (text) => showToast(text, 'info', 2000),
  });
  let current: Current | null = null;
  /** `statement` is what export re-runs (sorted, if sorted); `base` is the user's unsorted final statement. */
  let lastRun: { statement: string; base: string; readOnly: boolean } | null = null;
  let view: ViewState = { sort: null, filter: '' };
  let viewPending = false;
  let exportAbort: AbortController | null = null;

  const editor = createEditor(editorEl, { onRun: (sql) => void runQuery(sql) });

  const toolbar = new Toolbar({ runBar, resultBar, errorHost, footer: loadMoreHost }, {
    onRun: () => void runQuery(editor.getText()),
    onCancel: () => void cancel(),
    onForceStop: () => void forceStop(),
    onExport: (format) => void runExport(format),
    onCancelExport: () => exportAbort?.abort(),
    onLoadMore: () => void loadMore(),
  });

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

  toolbar.run.disabled = true;
  toolbar.setStatus('Starting DuckDB…');
  editor.focus();

  const [engine, history] = await booting;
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
    const filtered = view.filter.trim() ? ' · filtered' : '';
    const shown = current.closed ? `${rowsText(current.count, true)} shown · stream closed` : rowsText(current.count, current.done);
    toolbar.setStatus(`${shown}${filtered} · first ${Math.round(current.firstMs)} ms · total ${Math.round(current.totalMs)} ms`);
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

  async function sortBy(column: number): Promise<void> {
    const sort = view.sort;
    const dir: SortDir | null = sort?.column !== column ? 'asc' : sort.dir === 'asc' ? 'desc' : null;
    await applyView({ ...view, sort: dir ? { column, dir } : null });
  }

  /** Re-runs the last final statement with a new filter/sort. If busy, retries once the run ends. */
  async function applyView(next: ViewState): Promise<void> {
    if (!lastRun?.readOnly) return;
    if (engine.busy || toolbar.run.disabled) {
      view = next;
      viewPending = true;
      return;
    }
    viewPending = false;
    const base = lastRun.base;
    await runQuery(viewSql(base, next), { view: next, base });
  }

  let filterTimer = 0;
  filterInput.addEventListener('input', () => {
    clearTimeout(filterTimer);
    filterTimer = window.setTimeout(() => void applyView({ ...view, filter: filterInput.value }), 250);
  });

  async function profile(column: number, anchor: HTMLElement): Promise<void> {
    if (!lastRun?.readOnly || engine.busy || toolbar.run.disabled) return;
    if (current && !current.done) {
      // Profiling runs on the query connection, which ends the grid's stream (as export does).
      current.done = true;
      current.closed = true;
      toolbar.showLoadMore(false);
    }
    const name = current?.handle.columns[column]?.name ?? '';
    const pop = openPopover(anchor, `<div class="profile-title">${escapeHtml(name)}</div><div class="profile-loading">Profiling…</div>`);
    toolbar.run.disabled = true;
    try {
      const handle = await engine.run(profileSql(lastRun.statement, column));
      const page = await handle.fetch(1);
      const p = parseProfile(page.rows[0]);
      const pct = (n: number) => (p.total ? ` (${((n / p.total) * 100).toFixed(1)}%)` : '');
      const maxTop = Math.max(1, ...p.top.map((t) => t.count));
      pop.innerHTML = `<div class="profile-title">${escapeHtml(name)}</div>
        <dl>
          <dt>Rows</dt><dd>${p.total.toLocaleString()}</dd>
          <dt>Non-null</dt><dd>${p.nonNull.toLocaleString()}${pct(p.nonNull)}</dd>
          <dt>Distinct</dt><dd>${p.distinct.toLocaleString()}</dd>
          <dt>Min</dt><dd>${escapeHtml(p.min ?? 'NULL')}</dd>
          <dt>Max</dt><dd>${escapeHtml(p.max ?? 'NULL')}</dd>
        </dl>
        <div class="profile-sub">Most common</div>
        ${p.top.map((t) => `<div class="profile-bar"><span class="profile-val" title="${escapeHtml(t.value)}">${escapeHtml(t.value)}</span><span class="profile-n">${t.count.toLocaleString()}</span><i style="width:${(t.count / maxTop) * 100}%"></i></div>`).join('')}`;
    } catch (err) {
      pop.innerHTML = `<div class="profile-title">${escapeHtml(name)}</div><div class="profile-error">${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`;
    } finally {
      if (!restarting) toolbar.run.disabled = false;
      renderStatus();
    }
  }

  /** `resort` re-runs the previous final statement with a different order; it is not saved to history. */
  async function runQuery(sql: string, resort?: { view: ViewState; base: string }): Promise<void> {
    if (toolbar.run.disabled || engine.busy) return;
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
      const exportable = resort ? true : handle.columns.length > 0 && isReadOnly(handle.lastStatement);
      lastRun = { statement: handle.lastStatement, base: resort ? resort.base : handle.lastStatement, readOnly: exportable };
      if (!resort) {
        view = { sort: null, filter: '' };
        filterInput.value = '';
      } else view = resort.view;
      filterInput.disabled = !exportable;
      grid.setSort(view.sort, exportable);
      toolbar.setExportEnabled(exportable, 'Export needs a read-only final statement (SELECT, WITH, FROM, …)');
      if (!resort) await remember({ sql: sql.trim(), at: Date.now(), rows: page.done ? page.rows.length : null, ms: current.totalMs });
    } catch (err) {
      current = null;
      lastRun = null;
      if (!resort) {
        view = { sort: null, filter: '' };
        filterInput.value = '';
        filterInput.disabled = true;
      }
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
        if (viewPending) void applyView(view);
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
    await ready;
    for (const file of files) {
      try {
        await engine.addFile(file);
      } catch (err) {
        showToast(err instanceof UnsupportedFileError ? err.message : `Could not open ${file.name}: ${(err as Error).message}`, 'error');
      }
    }
    await refresh();
  }

  markReady();
  await refresh();
  toolbar.setState('idle');
  toolbar.setStatus('');
  return { engine, editor, grid };
}

const SPLIT_KEY = 'duckdb-viewer:split';

/** Drag the bar between editor and results; the editor height (as a fraction) is remembered. */
function setupSplitter(bar: HTMLElement, work: HTMLElement): void {
  const apply = (f: number) => work.style.setProperty('--editor-frac', String(Math.min(0.8, Math.max(0.12, f))));
  const saved = Number(localStorage.getItem(SPLIT_KEY));
  if (saved > 0) apply(saved);
  bar.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('dragging');
    const box = work.getBoundingClientRect();
    const move = (ev: PointerEvent) => apply((ev.clientY - box.top) / box.height);
    const up = () => {
      bar.classList.remove('dragging');
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', up);
      localStorage.setItem(SPLIT_KEY, work.style.getPropertyValue('--editor-frac'));
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
  });
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

let openPop: HTMLElement | null = null;

/** Small popover under `anchor`; closes on outside click or Escape. */
function openPopover(anchor: HTMLElement, html: string): HTMLElement {
  openPop?.remove();
  const pop = document.createElement('div');
  pop.className = 'popover profile';
  pop.innerHTML = html;
  document.body.append(pop);
  const a = anchor.getBoundingClientRect();
  pop.style.top = `${a.bottom + 6}px`;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 288, a.left - 120))}px`;
  openPop = pop;
  const close = (e: Event) => {
    if (e instanceof KeyboardEvent ? e.key !== 'Escape' : pop.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
    pop.remove();
    if (openPop === pop) openPop = null;
    document.removeEventListener('pointerdown', close, true);
    document.removeEventListener('keydown', close, true);
  };
  document.addEventListener('pointerdown', close, true);
  document.addEventListener('keydown', close, true);
  return pop;
}
