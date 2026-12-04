import { Engine } from './db/engine';

const app = document.getElementById('app')!;

if (import.meta.env.DEV && new URLSearchParams(location.search).has('grid-demo')) {
  const { mountGridDemo } = await import('./dev/grid-demo');
  mountGridDemo(app);
} else {
  const engine = await Engine.create();
  if (import.meta.env.DEV) (window as unknown as { __engine: Engine }).__engine = engine;
}
