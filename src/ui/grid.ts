import type { ColumnInfo } from '../db/types';
import { formatCell } from './format';
import { icon } from './icons';
import { normalize, selectionStats, selectionTsv, type CellPos, type CellRange, type SelectionStats } from './selection';

const ROW_HEIGHT = 26;
const BUFFER = 20;
const COL_BUFFER = 3;
const DEFAULT_WIDTH = 160;
const MIN_WIDTH = 48;
const MAX_AUTO_WIDTH = 320;

export type SortDir = 'asc' | 'desc';

export interface GridOptions {
  /** Header sort button clicked. Omit to hide sort buttons. */
  onSort?(column: number): void;
  /** Selection changed; `null` when nothing is selected. */
  onSelect?(info: { range: CellRange; stats: SelectionStats } | null): void;
  /** Header info button clicked; omit to hide it. Shown only while sorting is allowed. */
  onProfile?(column: number, anchor: HTMLElement): void;
  /** Feedback such as "Copied 12 cells". */
  onNotice?(text: string): void;
}

/**
 * Virtualized result grid: renders only the rows in view (plus a buffer).
 * Spreadsheet-style: row numbers, click/drag/shift range selection, keyboard navigation,
 * ⌘/Ctrl+C copies the selection as TSV, header sort buttons.
 */
export class ResultGrid {
  private columns: ColumnInfo[] = [];
  private rows: unknown[][] = [];
  private widths: number[] = [];
  private gutter = 48;
  private readonly root: HTMLDivElement;
  private readonly header: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private readonly spacer: HTMLDivElement;
  private readonly window: HTMLDivElement;
  private readonly empty: HTMLDivElement;
  private frame = 0;
  private anchor: CellPos | null = null;
  private focus: CellPos | null = null;
  private dragging = false;
  private sort: { column: number; dir: SortDir } | null = null;
  private sortable = false;
  private statsFrame = 0;
  /** Rendered rows by index, reused across frames while they stay in the window. */
  private cache = new Map<number, HTMLElement>();
  /** Rendered column window [c0, c1); a change invalidates the row cache. */
  private colWindow = { c0: 0, c1: 0 };

  constructor(parent: HTMLElement, private readonly opts: GridOptions = {}) {
    this.root = el('div', 'grid');
    this.root.tabIndex = 0;
    this.header = el('div', 'grid-header');
    this.body = el('div', 'grid-body');
    this.spacer = el('div', 'grid-spacer');
    this.window = el('div', 'grid-rows');
    this.empty = el('div', 'grid-empty');
    this.empty.innerHTML = '<div class="grid-empty-title">No results yet</div><div>Write a query and press <kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd></div>';
    this.spacer.append(this.window);
    this.body.append(this.spacer);
    this.root.append(this.header, this.body, this.empty);
    parent.append(this.root);
    this.body.addEventListener('scroll', () => this.schedule());
    this.body.addEventListener('dblclick', (e) => {
      const cell = (e.target as HTMLElement).closest<HTMLElement>('.cell');
      if (cell) void navigator.clipboard.writeText(cell.title || cell.textContent || '');
    });
    this.body.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', () => (this.dragging = false));
    this.root.addEventListener('keydown', (e) => this.onKey(e));
    this.updateEmpty();
  }

  setResult(columns: ColumnInfo[], rows: unknown[][]): void {
    this.columns = columns;
    this.rows = rows;
    // Fit the header (name + sort button) but stay compact; the user can drag to resize.
    this.widths = columns.map((c) => Math.max(DEFAULT_WIDTH, Math.min(MAX_AUTO_WIDTH, c.name.length * 8 + 64)));
    this.widths.forEach((w, i) => this.root.style.setProperty(`--w${i}`, `${w}px`));
    this.cache.clear();
    this.body.scrollTop = 0;
    this.body.scrollLeft = 0;
    this.setSelection(null, null);
    this.renderHeader();
    this.layout();
    this.updateEmpty();
  }

  appendRows(rows: unknown[][]): void {
    for (const r of rows) this.rows.push(r);
    this.layout();
    this.emitSelection();
  }

  clear(): void {
    this.sort = null;
    this.setResult([], []);
  }

  get rowCount(): number {
    return this.rows.length;
  }

  /** Show which column the result is sorted by (or none). */
  setSort(sort: { column: number; dir: SortDir } | null, sortable: boolean): void {
    this.sort = sort;
    this.sortable = sortable && !!this.opts.onSort;
    this.renderHeader();
  }

  private updateEmpty(): void {
    this.empty.hidden = this.columns.length > 0;
  }

  private totalWidth(): number {
    return this.gutter + this.widths.reduce((a, b) => a + b, 0);
  }

  private layout(): void {
    const digits = String(Math.max(1, this.rows.length)).length;
    const gutter = Math.max(44, digits * 8 + 20);
    if (gutter !== this.gutter) {
      this.gutter = gutter;
      this.root.style.setProperty('--gutter', `${gutter}px`);
    }
    this.spacer.style.height = `${this.rows.length * ROW_HEIGHT}px`;
    this.spacer.style.width = `${this.totalWidth()}px`;
    this.render();
  }

  private schedule(): void {
    this.header.scrollLeft = this.body.scrollLeft;
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private range(): CellRange | null {
    return this.anchor && this.focus ? normalize(this.anchor, this.focus) : null;
  }

  private renderHeader(): void {
    const range = this.range();
    const corner = el('div', 'corner');
    corner.title = 'Select all';
    corner.onclick = () => this.selectAll();
    const cols = this.columns.map((c, i) => {
      const col = el('div', 'col');
      if (range && i >= range.c0 && i <= range.c1) col.classList.add('sel');
      col.style.width = `var(--w${i})`;
      const top = el('div', 'col-top');
      const name = el('span', 'name');
      name.textContent = c.name;
      top.append(name);
      if (this.sortable) {
        const active = this.sort?.column === i ? this.sort.dir : null;
        const sort = el('button', active ? 'sort active' : 'sort');
        sort.textContent = active === 'asc' ? '▲' : active === 'desc' ? '▼' : '⇅';
        sort.title = active === 'asc' ? 'Sorted ascending — click for descending' : active === 'desc' ? 'Sorted descending — click to clear' : `Sort by ${c.name}`;
        sort.addEventListener('pointerdown', (e) => e.stopPropagation());
        sort.onclick = (e) => {
          e.stopPropagation();
          this.opts.onSort?.(i);
        };
        top.append(sort);
      }
      if (this.sortable && this.opts.onProfile) {
        const info = el('button', 'info');
        info.innerHTML = icon('info', 12);
        info.title = `Profile ${c.name}`;
        info.addEventListener('pointerdown', (e) => e.stopPropagation());
        info.onclick = (e) => {
          e.stopPropagation();
          this.opts.onProfile!(i, info);
        };
        top.append(info);
      }
      const type = el('span', 'type');
      type.textContent = c.type;
      const resize = el('span', 'resize');
      resize.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        this.startResize(e, i, col);
      });
      resize.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.autofit(i, col);
      });
      col.title = `${c.name} ${c.type}`;
      col.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !this.rows.length) return;
        const last = this.rows.length - 1;
        if (e.shiftKey && this.anchor) this.setSelection({ r: 0, c: this.anchor.c }, { r: last, c: i });
        else this.setSelection({ r: 0, c: i }, { r: last, c: i });
        this.root.focus();
      });
      col.append(top, type, resize);
      return col;
    });
    this.header.replaceChildren(corner, ...cols, el('div', 'header-fill'));
  }

  /** Fit column `i` to its header and the widest of (up to) the first 2,000 loaded values, as Excel does. */
  private autofit(i: number, _col: HTMLElement): void {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return;
    const style = getComputedStyle(this.root);
    ctx.font = `12px ${style.fontFamily}`;
    let widest = ctx.measureText(this.columns[i].name).width * 1.08 + (this.sortable ? 44 : 0);
    const type = this.columns[i].type;
    widest = Math.max(widest, ctx.measureText(type).width * 0.9);
    const n = Math.min(this.rows.length, 2000);
    for (let r = 0; r < n; r++) widest = Math.max(widest, ctx.measureText(formatCell(this.rows[r][i], type).text).width);
    this.widths[i] = Math.round(Math.min(600, Math.max(MIN_WIDTH, widest + 24)));
    this.setWidth(i);
  }

  /** Widths live in CSS variables, so a resize restyles cells without rebuilding any rows. */
  private setWidth(i: number): void {
    this.root.style.setProperty(`--w${i}`, `${this.widths[i]}px`);
    this.layout();
  }

  private startResize(e: PointerEvent, i: number, _col: HTMLElement): void {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = this.widths[i];
    const move = (ev: PointerEvent) => {
      this.widths[i] = Math.max(MIN_WIDTH, startWidth + ev.clientX - startX);
      this.setWidth(i);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /** Columns intersecting the horizontal viewport, plus a few on each side. */
  private visibleColumns(): { c0: number; c1: number; offset: number } {
    const left = this.body.scrollLeft;
    const right = left + (this.body.clientWidth || 1600);
    let x = this.gutter;
    let c0 = 0;
    while (c0 < this.widths.length && x + this.widths[c0] < left) x += this.widths[c0++];
    let c1 = c0;
    let end = x;
    while (c1 < this.widths.length && end <= right) end += this.widths[c1++];
    const lo = Math.max(0, c0 - COL_BUFFER);
    let offset = x;
    for (let c = lo; c < c0; c++) offset -= this.widths[c];
    return { c0: lo, c1: Math.min(this.widths.length, c1 + COL_BUFFER), offset: offset - this.gutter };
  }

  private render(): void {
    const viewport = this.body.clientHeight || 600;
    const first = Math.max(0, Math.floor(this.body.scrollTop / ROW_HEIGHT) - BUFFER);
    const last = Math.min(this.rows.length, Math.ceil((this.body.scrollTop + viewport) / ROW_HEIGHT) + BUFFER);
    const cols = this.visibleColumns();
    if (cols.c0 !== this.colWindow.c0 || cols.c1 !== this.colWindow.c1) {
      this.cache.clear();
      this.colWindow = { c0: cols.c0, c1: cols.c1 };
    }
    this.root.style.setProperty('--col-offset', `${cols.offset}px`);
    this.window.style.transform = `translateY(${first * ROW_HEIGHT}px)`;
    const range = this.range();
    const next = new Map<number, HTMLElement>();
    const list: HTMLElement[] = [];
    for (let r = first; r < last; r++) {
      const row = this.cache.get(r) ?? this.renderRow(r, range);
      next.set(r, row);
      list.push(row);
    }
    this.cache = next;
    const children = this.window.children;
    const same = children.length === list.length && list.every((row, i) => children[i] === row);
    if (!same) this.window.replaceChildren(...list);
  }

  private renderRow(r: number, range: CellRange | null): HTMLElement {
    const row = this.rows[r];
    const div = el('div', r % 2 ? 'grid-row odd' : 'grid-row');
    div.dataset.r = String(r);
    const inRows = range !== null && r >= range.r0 && r <= range.r1;
    // Row number comes from CSS (attr), so it is not part of the row's text content.
    const num = el('div', inRows ? 'rownum sel' : 'rownum');
    num.dataset.n = String(r + 1);
    div.append(num, el('div', 'col-pad'));
    const { c0, c1 } = this.colWindow;
    for (let c = c0; c < c1; c++) {
      const f = formatCell(row[c], this.columns[c].type);
      const cell = el('div', f.isNull ? 'cell null' : f.align === 'right' ? 'cell num' : 'cell');
      cell.dataset.c = String(c);
      if (inRows && c >= range!.c0 && c <= range!.c1) cell.classList.add('sel');
      if (this.focus && this.focus.r === r && this.focus.c === c) cell.classList.add('active');
      cell.style.width = `var(--w${c})`;
      cell.textContent = f.text;
      if (!f.isNull) cell.title = f.text;
      div.append(cell);
    }
    return div;
  }

  private posFrom(target: Element | null): CellPos | null {
    const rowEl = target?.closest<HTMLElement>('.grid-row');
    if (!rowEl) return null;
    const r = Number(rowEl.dataset.r);
    const cellEl = target!.closest<HTMLElement>('.cell');
    if (cellEl) return { r, c: Number(cellEl.dataset.c) };
    if (target!.closest('.rownum')) return { r, c: -1 };
    return null;
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const pos = this.posFrom(e.target as Element);
    if (!pos) return;
    const lastCol = this.columns.length - 1;
    if (pos.c === -1) {
      // Row number: select whole row(s).
      if (e.shiftKey && this.anchor) this.setSelection({ r: this.anchor.r, c: 0 }, { r: pos.r, c: lastCol });
      else this.setSelection({ r: pos.r, c: 0 }, { r: pos.r, c: lastCol });
    } else if (e.shiftKey && this.anchor) this.setSelection(this.anchor, pos);
    else this.setSelection(pos, pos);
    this.dragging = pos.c !== -1;
    this.root.focus({ preventScroll: true });
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.dragging || !this.anchor) return;
    const pos = this.posFrom(document.elementFromPoint(e.clientX, e.clientY));
    if (pos && pos.c >= 0 && (pos.r !== this.focus?.r || pos.c !== this.focus?.c)) this.setSelection(this.anchor, pos);
  }

  private onKey(e: KeyboardEvent): void {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      this.selectAll();
      return;
    }
    if (mod && e.key.toLowerCase() === 'c') {
      const range = this.range();
      if (!range) return;
      e.preventDefault();
      const text = selectionTsv(this.rows, this.columns, range, e.shiftKey);
      const cells = (range.r1 - range.r0 + 1) * (range.c1 - range.c0 + 1);
      void navigator.clipboard.writeText(text).then(
        () => this.opts.onNotice?.(`Copied ${cells.toLocaleString()} ${cells === 1 ? 'cell' : 'cells'}${e.shiftKey ? ' with headers' : ''}`),
        () => this.opts.onNotice?.('Copy failed: clipboard access was denied'),
      );
      return;
    }
    if (e.key === 'Escape') {
      this.setSelection(null, null);
      return;
    }
    const page = Math.max(1, Math.floor(this.body.clientHeight / ROW_HEIGHT) - 1);
    const moves: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      PageUp: [-page, 0],
      PageDown: [page, 0],
      Tab: [0, e.shiftKey ? -1 : 1],
      Enter: [e.shiftKey ? -1 : 1, 0],
    };
    const mv = moves[e.key];
    if (!mv || !this.focus || !this.rows.length) return;
    e.preventDefault();
    const lastR = this.rows.length - 1;
    const lastC = this.columns.length - 1;
    let [dr, dc] = mv;
    if (mod && e.key.startsWith('Arrow')) {
      // Ctrl/⌘+arrow jumps to the edge, as in Excel.
      dr = dr ? dr * lastR : 0;
      dc = dc ? dc * lastC : 0;
    }
    const next = { r: clamp(this.focus.r + dr, 0, lastR), c: clamp(this.focus.c + dc, 0, lastC) };
    const extend = e.shiftKey && e.key !== 'Tab' && e.key !== 'Enter';
    this.setSelection(extend ? this.anchor : next, next);
    this.scrollIntoView(next);
  }

  private selectAll(): void {
    if (!this.rows.length || !this.columns.length) return;
    this.setSelection({ r: 0, c: 0 }, { r: this.rows.length - 1, c: this.columns.length - 1 });
    this.root.focus({ preventScroll: true });
  }

  private scrollIntoView(pos: CellPos): void {
    const top = pos.r * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT;
    const headerless = this.body.clientHeight;
    if (top < this.body.scrollTop) this.body.scrollTop = top;
    else if (bottom > this.body.scrollTop + headerless) this.body.scrollTop = bottom - headerless;
    let left = this.gutter;
    for (let c = 0; c < pos.c; c++) left += this.widths[c];
    const right = left + this.widths[pos.c];
    const visibleLeft = this.body.scrollLeft + this.gutter;
    if (left < visibleLeft) this.body.scrollLeft = left - this.gutter;
    else if (right > this.body.scrollLeft + this.body.clientWidth) this.body.scrollLeft = right - this.body.clientWidth;
  }

  private setSelection(anchor: CellPos | null, focus: CellPos | null): void {
    this.anchor = anchor;
    this.focus = focus;
    this.paintSelection();
    this.emitSelection();
  }

  /** Updates selection classes in place; rebuilding the DOM here would swallow clicks and double-clicks. */
  private paintSelection(): void {
    const range = this.range();
    const cols = this.header.querySelectorAll<HTMLElement>('.col');
    cols.forEach((col, c) => col.classList.toggle('sel', !!range && c >= range.c0 && c <= range.c1));
    for (const row of this.window.children as HTMLCollectionOf<HTMLElement>) {
      const r = Number(row.dataset.r);
      const inRows = !!range && r >= range.r0 && r <= range.r1;
      const cells = row.children as HTMLCollectionOf<HTMLElement>;
      cells[0].classList.toggle('sel', inRows);
      for (let k = 2; k < cells.length; k++) {
        const c = Number(cells[k].dataset.c);
        cells[k].classList.toggle('sel', inRows && c >= range!.c0 && c <= range!.c1);
        cells[k].classList.toggle('active', !!this.focus && this.focus.r === r && this.focus.c === c);
      }
    }
  }

  private emitSelection(): void {
    if (!this.opts.onSelect || this.statsFrame) return;
    this.statsFrame = requestAnimationFrame(() => {
      this.statsFrame = 0;
      const range = this.range();
      this.opts.onSelect!(range ? { range, stats: selectionStats(this.rows, this.columns, range) } : null);
    });
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}
