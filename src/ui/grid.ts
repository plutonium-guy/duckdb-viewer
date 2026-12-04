import type { ColumnInfo } from '../db/types';
import { formatCell } from './format';

const ROW_HEIGHT = 24;
const BUFFER = 20;
const DEFAULT_WIDTH = 160;
const MIN_WIDTH = 48;

/** Virtualized result grid: renders only the rows in view (plus a buffer). */
export class ResultGrid {
  private columns: ColumnInfo[] = [];
  private rows: unknown[][] = [];
  private widths: number[] = [];
  private readonly header: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private readonly spacer: HTMLDivElement;
  private readonly window: HTMLDivElement;
  private frame = 0;

  constructor(parent: HTMLElement) {
    const root = el('div', 'grid');
    this.header = el('div', 'grid-header');
    this.body = el('div', 'grid-body');
    this.spacer = el('div', 'grid-spacer');
    this.window = el('div', 'grid-rows');
    this.spacer.append(this.window);
    this.body.append(this.spacer);
    root.append(this.header, this.body);
    parent.append(root);
    this.body.addEventListener('scroll', () => this.schedule());
    this.body.addEventListener('dblclick', (e) => {
      const cell = (e.target as HTMLElement).closest<HTMLElement>('.cell');
      if (cell) void navigator.clipboard.writeText(cell.title || cell.textContent || '');
    });
  }

  setResult(columns: ColumnInfo[], rows: unknown[][]): void {
    this.columns = columns;
    this.rows = rows;
    this.widths = columns.map(() => DEFAULT_WIDTH);
    this.body.scrollTop = 0;
    this.body.scrollLeft = 0;
    this.renderHeader();
    this.layout();
  }

  appendRows(rows: unknown[][]): void {
    for (const r of rows) this.rows.push(r);
    this.layout();
  }

  clear(): void {
    this.setResult([], []);
  }

  get rowCount(): number {
    return this.rows.length;
  }

  private totalWidth(): number {
    return this.widths.reduce((a, b) => a + b, 0);
  }

  private layout(): void {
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

  private renderHeader(): void {
    this.header.replaceChildren(
      ...this.columns.map((c, i) => {
        const col = el('div', 'col');
        col.style.width = `${this.widths[i]}px`;
        const name = el('span', 'name');
        name.textContent = c.name;
        const type = el('span', 'type');
        type.textContent = c.type;
        const resize = el('span', 'resize');
        resize.addEventListener('pointerdown', (e) => this.startResize(e, i, col));
        col.title = `${c.name} ${c.type}`;
        col.append(name, type, resize);
        return col;
      }),
    );
  }

  private startResize(e: PointerEvent, i: number, col: HTMLElement): void {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = this.widths[i];
    const move = (ev: PointerEvent) => {
      this.widths[i] = Math.max(MIN_WIDTH, startWidth + ev.clientX - startX);
      col.style.width = `${this.widths[i]}px`;
      this.layout();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  private render(): void {
    const viewport = this.body.clientHeight || 600;
    const first = Math.max(0, Math.floor(this.body.scrollTop / ROW_HEIGHT) - BUFFER);
    const last = Math.min(this.rows.length, Math.ceil((this.body.scrollTop + viewport) / ROW_HEIGHT) + BUFFER);
    this.window.style.transform = `translateY(${first * ROW_HEIGHT}px)`;
    const frag = document.createDocumentFragment();
    for (let r = first; r < last; r++) frag.append(this.renderRow(this.rows[r]));
    this.window.replaceChildren(frag);
  }

  private renderRow(row: unknown[]): HTMLElement {
    const div = el('div', 'grid-row');
    for (let c = 0; c < this.columns.length; c++) {
      const f = formatCell(row[c], this.columns[c].type);
      const cell = el('div', f.isNull ? 'cell null' : f.align === 'right' ? 'cell num' : 'cell');
      cell.style.width = `${this.widths[c]}px`;
      cell.textContent = f.text;
      if (!f.isNull) cell.title = f.text;
      div.append(cell);
    }
    return div;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}
