import type { CatalogTable } from '../db/types';
import type { HistoryEntry } from '../history/store';
import { icon } from './icons';

export interface SidebarProps {
  tables: CatalogTable[];
  history: HistoryEntry[];
  onInsert(name: string): void;
  onRemove(viewName: string): void;
  onPickHistory(sql: string): void;
}

const expanded = new Set<string>();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Renders the table tree and the history list into `root` (replacing its content). */
export function renderSidebar(root: HTMLElement, p: SidebarProps): void {
  const tables = el('div', 'tables');
  if (p.tables.length === 0) {
    const empty = el('div', 'empty');
    empty.innerHTML = `${icon('file', 22)}<div>Drop CSV, TSV, Parquet or JSON files anywhere</div>`;
    tables.append(empty);
  }
  for (const t of p.tables) {
    const item = el('div', 'table');
    const head = el('div', 'table-head');
    const toggle = el('button', expanded.has(t.name) ? 'toggle expanded' : 'toggle');
    toggle.innerHTML = icon('chevron', 12);
    toggle.title = 'Show columns';
    toggle.onclick = () => {
      if (expanded.has(t.name)) expanded.delete(t.name);
      else expanded.add(t.name);
      renderSidebar(root, p);
    };
    const name = el('button', 'table-name', t.name);
    name.title = `Insert ${t.name}`;
    name.onclick = () => {
      expanded.add(t.name);
      p.onInsert(t.name);
      renderSidebar(root, p);
    };
    head.append(toggle);
    const kind = el('span', t.fromFile ? 'kind-icon file-icon' : 'kind-icon');
    kind.innerHTML = icon(t.fromFile ? 'file' : 'table', 14);
    kind.title = t.fromFile ? 'File' : 'Table / view';
    head.append(kind, name, el('span', 'badge', String(t.columns.length)));
    if (t.fromFile) {
      const remove = el('button', 'remove');
      remove.innerHTML = icon('x', 12);
      remove.title = `Remove ${t.name}`;
      remove.onclick = () => p.onRemove(t.name);
      head.append(remove);
    }
    item.append(head);
    if (expanded.has(t.name)) {
      const cols = el('div', 'columns');
      for (const c of t.columns) {
        const row = el('div', 'column');
        const cn = el('button', 'column-name', c.name);
        cn.onclick = () => p.onInsert(c.name);
        row.append(cn, el('span', 'column-type', c.type));
        cols.append(row);
      }
      item.append(cols);
    }
    tables.append(item);
  }

  const history = el('div', 'history');
  for (const h of p.history) {
    const firstLine = h.sql.trim().split('\n')[0];
    const item = el('button', 'history-item');
    item.append(el('span', 'history-sql', firstLine), el('span', 'history-meta', `${ago(h.at)}${h.rows !== null ? ` · ${h.rows.toLocaleString()} rows` : ''}`));
    item.title = `${new Date(h.at).toLocaleString()}\n\n${h.sql}`;
    item.onclick = () => p.onPickHistory(h.sql);
    history.append(item);
  }

  root.replaceChildren(section('table', 'Tables', p.tables.length), tables, section('clock', 'History', p.history.length), history);
}

function section(iconName: 'table' | 'clock', title: string, count: number): HTMLElement {
  const h = el('h2', 'section');
  h.innerHTML = `${icon(iconName, 13)}<span>${title}</span>`;
  if (count) h.append(el('span', 'badge', String(count)));
  return h;
}

function ago(at: number): string {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(at).toLocaleDateString();
}
