export type RunState = 'idle' | 'running' | 'force-available';

export interface ToolbarHandlers {
  onRun(): void;
  onCancel(): void;
  onForceStop(): void;
  onExport(format: 'csv' | 'parquet'): void;
  onCancelExport(): void;
  onLoadMore(): void;
}

export class Toolbar {
  readonly run: HTMLButtonElement;
  readonly cancel: HTMLButtonElement;
  readonly exportCsv: HTMLButtonElement;
  readonly exportParquet: HTMLButtonElement;
  readonly loadMore: HTMLButtonElement;
  readonly exportCancel: HTMLButtonElement;
  private readonly exportStatus: HTMLSpanElement;
  private exportReason = '';
  private exportAllowed = false;
  private exporting = false;
  private readonly status: HTMLSpanElement;
  private readonly error: HTMLDivElement;
  private state: RunState = 'idle';

  constructor(bar: HTMLElement, errorHost: HTMLElement, loadMoreHost: HTMLElement, h: ToolbarHandlers) {
    this.run = button('run', '▶ Run', 'Run (⌘↵ / Ctrl↵)', h.onRun);
    this.run.classList.add('primary');
    this.cancel = button('cancel', 'Cancel', 'Cancel the running query', () => (this.state === 'force-available' ? h.onForceStop() : h.onCancel()));
    this.status = Object.assign(document.createElement('span'), { id: 'status', className: 'status' });
    this.exportCsv = button('export-csv', 'Export CSV', 'Export full result as CSV', () => h.onExport('csv'));
    this.exportParquet = button('export-parquet', 'Export Parquet', 'Export full result as Parquet', () => h.onExport('parquet'));
    this.exportCancel = button('export-cancel', 'Cancel export', 'Stop the running export', h.onCancelExport);
    this.exportStatus = Object.assign(document.createElement('span'), { id: 'export-status', className: 'status' });
    this.loadMore = button('load-more', 'Load next 100k', 'Fetch the next 100,000 rows', h.onLoadMore);
    this.error = Object.assign(document.createElement('div'), { id: 'error', className: 'error' });
    bar.append(this.run, this.cancel, this.status, spacer(), this.exportStatus, this.exportCancel, this.exportCsv, this.exportParquet);
    errorHost.append(this.error);
    loadMoreHost.append(this.loadMore);
    this.setState('idle');
    this.setExportEnabled(false, 'Run a read-only query to export');
    this.showLoadMore(false);
    this.showError(null);
  }

  setState(state: RunState): void {
    this.state = state;
    this.run.disabled = state !== 'idle';
    this.cancel.hidden = state === 'idle';
    this.cancel.disabled = false;
    this.cancel.textContent = state === 'force-available' ? 'Force stop' : 'Cancel';
    this.cancel.classList.toggle('danger', state === 'force-available');
    if (state === 'running') this.setStatus('Running…');
    if (state === 'force-available') this.setStatus('Still running… force stop restarts DuckDB');
  }

  setStatus(text: string): void {
    this.status.textContent = text;
  }

  showError(message: string | null): void {
    this.error.hidden = message === null;
    this.error.textContent = message ?? '';
  }

  setExportEnabled(enabled: boolean, reason = ''): void {
    this.exportAllowed = enabled;
    this.exportReason = reason;
    this.syncExport();
  }

  setExporting(exporting: boolean): void {
    this.exporting = exporting;
    this.syncExport();
  }

  setExportStatus(text: string): void {
    this.exportStatus.textContent = text;
  }

  private syncExport(): void {
    for (const b of [this.exportCsv, this.exportParquet]) {
      b.disabled = !this.exportAllowed || this.exporting;
      b.title = this.exportAllowed ? b.dataset.title ?? '' : this.exportReason;
    }
    this.exportCancel.hidden = !this.exporting;
  }

  showLoadMore(visible: boolean): void {
    this.loadMore.hidden = !visible;
  }
}

function button(id: string, label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.id = id;
  b.textContent = label;
  b.title = title;
  b.dataset.title = title;
  b.onclick = onClick;
  return b;
}

function spacer(): HTMLSpanElement {
  return Object.assign(document.createElement('span'), { className: 'spacer' });
}
