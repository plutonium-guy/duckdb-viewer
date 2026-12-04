import { Engine } from './db/engine';

const engine = await Engine.create();
if (import.meta.env.DEV) (window as unknown as { __engine: Engine }).__engine = engine;
