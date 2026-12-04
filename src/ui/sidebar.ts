import type { CatalogTable } from '../db/types';
import type { HistoryEntry } from '../history/store';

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
  if (p.tables.length === 0) tables.append(el('div', 'empty', 'Drop CSV, TSV, Parquet or JSON files anywhere'));
  for (const t of p.tables) {
    const item = el('div', 'table');
    const head = el('div', 'table-head');
    const toggle = el('button', 'toggle', expanded.has(t.name) ? '▾' : '▸');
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
    if (t.fromFile) head.append(Object.assign(el('span', 'file-icon', '🗎'), { title: 'File' }));
    head.append(name);
    if (t.fromFile) {
      const remove = el('button', 'remove', '×');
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
    const item = el('button', 'history-item', firstLine);
    item.title = `${new Date(h.at).toLocaleString()}\n\n${h.sql}`;
    item.onclick = () => p.onPickHistory(h.sql);
    history.append(item);
  }

  root.replaceChildren(el('h2', 'section', 'Tables'), tables, el('h2', 'section', 'History'), history);
}
