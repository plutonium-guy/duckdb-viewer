import { startApp } from './app';

const root = document.getElementById('app')!;
const demo = import.meta.env.DEV ? new URLSearchParams(location.search) : null;

if (demo?.has('grid-demo')) {
  const { mountGridDemo } = await import('./dev/grid-demo');
  mountGridDemo(root);
} else if (demo?.has('editor-demo')) {
  const { mountEditorDemo } = await import('./dev/editor-demo');
  mountEditorDemo(root);
} else {
  const app = await startApp(root);
  if (import.meta.env.DEV) Object.assign(window, { __engine: app.engine, __app: app });
}
