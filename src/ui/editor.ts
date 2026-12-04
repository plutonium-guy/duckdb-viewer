import { basicSetup } from 'codemirror';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { sql, SQLDialect, StandardSQL } from '@codemirror/lang-sql';
import { completeFromList, type Completion } from '@codemirror/autocomplete';
import type { CatalogTable } from '../db/types';

const DRAFT_KEY = 'duckdb-viewer:draft';
const DUCKDB_EXTRAS =
  'pivot unpivot qualify summarize describe exclude replace columns read_csv_auto read_parquet read_json_auto range unnest list struct ' +
  'copy attach detach pragma install load macro sample using ilike glob similar asof positional anti semi';

const DuckDBDialect = SQLDialect.define({
  ...StandardSQL.spec,
  keywords: `${StandardSQL.spec.keywords ?? ''} ${DUCKDB_EXTRAS}`,
});

export interface EditorApi {
  getText(): string;
  setText(s: string): void;
  insertAtCursor(s: string): void;
  setSchema(tables: CatalogTable[]): void;
  focus(): void;
}

/** SQL language with table/column completion, plus bare column names from every table. */
function sqlFor(tables: CatalogTable[]) {
  const schema: Record<string, string[]> = {};
  const columns = new Map<string, Completion>();
  for (const t of tables) {
    schema[t.name] = t.columns.map((c) => c.name);
    for (const c of t.columns) if (!columns.has(c.name)) columns.set(c.name, { label: c.name, type: 'property', detail: c.type });
  }
  const lang = sql({ dialect: DuckDBDialect, schema, upperCaseKeywords: true });
  return [lang, DuckDBDialect.language.data.of({ autocomplete: completeFromList([...columns.values()]) })];
}

export function createEditor(parent: HTMLElement, opts: { onRun(sql: string): void }): EditorApi {
  const language = new Compartment();
  let saveTimer = 0;

  const runCommand = (view: EditorView) => {
    const sel = view.state.selection.main;
    opts.onRun(sel.empty ? view.state.doc.toString() : view.state.sliceDoc(sel.from, sel.to));
    return true;
  };

  const runKey = Prec.highest(
    keymap.of(['Mod-Enter', 'Ctrl-Enter'].map((key) => ({ key, run: runCommand }))),
  );

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: localStorage.getItem(DRAFT_KEY) ?? '',
      extensions: [
        runKey,
        basicSetup,
        language.of(sqlFor([])),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged) return;
          clearTimeout(saveTimer);
          saveTimer = window.setTimeout(() => localStorage.setItem(DRAFT_KEY, u.state.doc.toString()), 500);
        }),
      ],
    }),
  });

  return {
    getText: () => view.state.doc.toString(),
    setText(s) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: s }, selection: { anchor: s.length } });
    },
    insertAtCursor(s) {
      view.dispatch(view.state.replaceSelection(s));
      view.focus();
    },
    setSchema(tables) {
      view.dispatch({ effects: language.reconfigure(sqlFor(tables)) });
    },
    focus: () => view.focus(),
  };
}
