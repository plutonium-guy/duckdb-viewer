import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { HistoryStore } from '../../src/history/store';

let n = 0;
const fresh = () => HistoryStore.open(`test-${++n}`);
const entry = (sql: string, at: number) => ({ sql, at, rows: 1, ms: 2 });

describe('HistoryStore', () => {
  it('lists newest first', async () => {
    const h = await fresh();
    await h.add(entry('a', 1));
    await h.add(entry('b', 2));
    expect((await h.list()).map((e) => e.sql)).toEqual(['b', 'a']);
  });

  it('caps at 500 entries, evicting the oldest', async () => {
    const h = await fresh();
    for (let i = 0; i < 501; i++) await h.add(entry(`q${i}`, i));
    const list = await h.list();
    expect(list).toHaveLength(500);
    expect(list[0].sql).toBe('q500');
    expect(list.at(-1)!.sql).toBe('q1');
  });

  it('skips an exact repeat of the newest entry', async () => {
    const h = await fresh();
    await h.add(entry('same', 1));
    await h.add(entry('same', 2));
    expect(await h.list()).toHaveLength(1);
  });

  it('keeps a repeat when another query came in between', async () => {
    const h = await fresh();
    await h.add(entry('same', 1));
    await h.add(entry('other', 2));
    await h.add(entry('same', 3));
    expect((await h.list()).map((e) => e.sql)).toEqual(['same', 'other', 'same']);
  });

  it('persists across reopen', async () => {
    const name = `persist-${++n}`;
    await (await HistoryStore.open(name)).add(entry('kept', 1));
    expect((await (await HistoryStore.open(name)).list()).map((e) => e.sql)).toEqual(['kept']);
  });
});
