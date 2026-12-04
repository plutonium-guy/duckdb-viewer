export interface HistoryEntry {
  id?: number;
  sql: string;
  /** Epoch milliseconds. */
  at: number;
  rows: number | null;
  ms: number;
}

const STORE = 'queries';
const CAP = 500;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Query history in IndexedDB, newest first, capped at 500 entries. */
export class HistoryStore {
  private constructor(private readonly db: IDBDatabase) {}

  static async open(dbName = 'duckdb-viewer'): Promise<HistoryStore> {
    const open = indexedDB.open(dbName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    return new HistoryStore(await req(open));
  }

  async add(entry: Omit<HistoryEntry, 'id'>): Promise<void> {
    const store = this.db.transaction(STORE, 'readwrite').objectStore(STORE);
    const newest = await req(store.openCursor(null, 'prev'));
    if (newest && (newest.value as HistoryEntry).sql === entry.sql) return;
    await req(store.add(entry));
    const count = await req(store.count());
    if (count <= CAP) return;
    let excess = count - CAP;
    const cursor = store.openCursor();
    await new Promise<void>((resolve, reject) => {
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c || excess === 0) return resolve();
        c.delete();
        excess--;
        c.continue();
      };
    });
  }

  async list(): Promise<HistoryEntry[]> {
    const all = await req(this.db.transaction(STORE).objectStore(STORE).getAll());
    return (all as HistoryEntry[]).reverse();
  }
}
