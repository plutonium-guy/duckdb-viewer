import { basicSetup } from 'codemirror';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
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

/** Token colours come from CSS variables so the editor follows the app's light/dark theme. */
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: 'var(--syn-keyword)', fontWeight: '600' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--syn-number)' },
  { tag: [t.lineComment, t.blockComment, t.comment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.standard(t.name), t.typeName], color: 'var(--syn-function)' },
  { tag: [t.operator, t.punctuation, t.bracket], color: 'var(--syn-punct)' },
  { tag: [t.special(t.name), t.propertyName], color: 'var(--syn-ident)' },
]);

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
        syntaxHighlighting(highlight),
        placeholder('-- Drop a CSV, Parquet or JSON file, then:\nSELECT * FROM my_file LIMIT 100'),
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
