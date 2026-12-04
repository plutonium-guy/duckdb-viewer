import { createEditor } from '../ui/editor';

/** Dev-only page used by tests/e2e/editor.spec.ts. */
export function mountEditorDemo(parent: HTMLElement): void {
  const w = window as unknown as { __runs: string[]; __editor: unknown };
  w.__runs = [];
  w.__editor = createEditor(parent, { onRun: (sql) => w.__runs.push(sql) });
}
