/**
 * Storage for browsers without synchronous OPFS access handles: Chromium before 108 (getSize, truncate, flush and close are async
 * there) and Android before 109 (no OPFS at all). SQLite runs in memory; whole-database snapshots go to IndexedDB.
 *
 *  - a local write is saved before the owner answers it (`settled`), changes from the hub within SAVE_MS
 *  - a snapshot is a consistent earlier state: after a crash the replica resumes from its older cursor and the hub sends the rest
 *  - exclusive like the OPFS pool: a Web Lock held for as long as this Worker lives
 *  - a save rewrites the whole database, so the cost grows with its size: meant for scopes of a few MB
 *  - a browser upgraded past the limits above starts a new OPFS database; writes still queued in a snapshot are not carried over
 */
import type { Conn } from "../../core/db.ts";
import type { OpfsPool, PoolOpts } from "./sqlite.ts";

const SAVE_MS = 2000;
const RETRY_MS = 10_000;

/** False only when the browser certainly lacks synchronous handles. A passing error is left to the OPFS pool, which retries: falling back then would split a device's data over two stores. */
export async function hasSyncHandles(): Promise<boolean> {
  const F = (globalThis as any).FileSystemFileHandle;
  if (!F?.prototype?.createSyncAccessHandle || !navigator.storage?.getDirectory) return false;
  try {
    const dir = await navigator.storage.getDirectory(), name = ".deltadb-check-" + crypto.randomUUID();
    const h = await ((await dir.getFileHandle(name, { create: true })) as any).createSyncAccessHandle();
    const closing = h.close();
    await closing;
    await dir.removeEntry(name);
    return typeof closing?.then !== "function";
  } catch { return true; }
}

const done = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

export async function openSnapshotPool(sqlite3: any, o: PoolOpts, connOf: (d: any) => Conn): Promise<OpfsPool> {
  const { capi, wasm } = sqlite3, id = "deltadb-snapshots:" + (o.directory ?? ".deltadb");
  await new Promise<void>((got, fail) => { navigator.locks.request(id, () => { got(); return new Promise<void>(() => {}); }).catch(fail); });
  const rq = indexedDB.open(id, 1);
  rq.onupgradeneeded = () => void rq.result.createObjectStore("files");
  const store = await done(rq);
  const files = new Map<string, Uint8Array>();
  {
    const s = store.transaction("files").objectStore("files");
    const [names, data] = await Promise.all([done(s.getAllKeys()), done(s.getAll())]);
    names.forEach((n, i) => files.set(String(n), data[i]));
  }

  const open = new Map<string, any>();
  const dirty = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;

  const put = (names: string[]) => new Promise<void>((resolve, reject) => {
    const tx = store.transaction("files", "readwrite"), s = tx.objectStore("files");
    for (const n of names) { const b = files.get(n); if (b) s.put(b, n); else s.delete(n); }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  const later = (ms: number) => { timer ??= setTimeout(() => { timer = null; void settled(); }, ms); };
  /** Save until nothing is dirty. A failed save (quota) keeps its databases dirty and is tried again: the write itself stands, in memory and on its way to the hub. */
  const drain = async () => {
    while (dirty.size) {
      const names = [...dirty];
      dirty.clear();
      try {
        for (const n of names) { const d = open.get(n); if (d) files.set(n, capi.sqlite3_js_db_export(d)); }
        await put(names);
      } catch (e) {
        for (const n of names) dirty.add(n);
        console.warn("[deltadb] snapshot not saved, trying again:", e);
        later(RETRY_MS);
        return;
      }
    }
  };
  const settled = () => (running ??= drain().finally(() => { running = null; }));

  return {
    kind: "snapshots",
    version: sqlite3.version.libVersion,
    capacity: () => Math.max(o.capacity, files.size), // there are no slots to run out of
    fileCount: () => files.size,
    files: () => [...files.keys()],
    remove(name) { const had = files.delete(name); dirty.add(name); void settled(); return had; },
    settled,
    open(name) {
      const d = new sqlite3.oo1.DB(":memory:", "c"), bytes = files.get(name);
      if (bytes) d.checkRc(capi.sqlite3_deserialize(d.pointer, "main", wasm.allocFromTypedArray(bytes), bytes.length, bytes.length, capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE));
      open.set(name, d);
      capi.sqlite3_commit_hook(d.pointer, () => { dirty.add(name); later(SAVE_MS); return 0; }, 0);
      return { ...connOf(d), close() { files.set(name, capi.sqlite3_js_db_export(d)); open.delete(name); dirty.add(name); void settled(); d.close(); } };
    },
  };
}
