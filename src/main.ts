import { Engine } from './db/engine';

const app = document.getElementById('app')!;

const demo = import.meta.env.DEV ? new URLSearchParams(location.search) : null;

if (demo?.has('grid-demo')) {
  const { mountGridDemo } = await import('./dev/grid-demo');
  mountGridDemo(app);
} else if (demo?.has('editor-demo')) {
  const { mountEditorDemo } = await import('./dev/editor-demo');
  mountEditorDemo(app);
} else {
  const engine = await Engine.create();
  if (import.meta.env.DEV) (window as unknown as { __engine: Engine }).__engine = engine;
}
