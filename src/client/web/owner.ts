/**
 * The owner: runs inside a dedicated Worker, owns SQLite WASM + the OPFS pool + every scope's Replica and WebSocket, and answers the
 * page's calls. The app ships a tiny worker entry:
 *
 *     import { startOwner } from "deltadb/web/owner";
 *     import { migrations } from "./generated.ts";
 *     startOwner({ migrations, url: (scope) => `wss://api.example.com/ws/${scope}`, clientId: (scope) => deviceId + ":" + scope });
 *
 * Only ONE owner may exist per origin at a time (the OPFS pool is exclusive); leader.ts elects it.
 */
import type { Migration } from "../../core/migrate.ts";
import type { ScopeHandle } from "../api.ts";
import { ScopeManager, type ScopeManagerOpts } from "../scopes.ts";
import { openPool, type PoolOpts } from "./sqlite.ts";
import type { Op, WorkerEvent, WorkerMsg, WorkerReq } from "./protocol.ts";

export interface OwnerConfig extends Pick<ScopeManagerOpts, "url" | "clientId" | "idleMs" | "maxActive" | "maxConnecting" | "client"> {
  /** one list for every scope, or a function of the scope key when the app has scopes of different kinds */
  migrations: Migration[] | ((scope: string) => Migration[]);
  /** where sqlite3.wasm lives (default: next to this worker script) */
  wasmUrl?: string;
  /** OPFS directory for the databases (default ".deltadb") */
  directory?: string;
}

const fileOf = (scope: string) => "/scope-" + encodeURIComponent(scope).replace(/%/g, "_") + ".sqlite3";

export async function startOwner(cfg: OwnerConfig) {
  const post = (m: WorkerMsg) => (self as any).postMessage(m);
  try {
    const maxActive = cfg.maxActive ?? 8;
    // one slot per open database and one per journal in flight, plus spares: reserved up front (running out fails lazily with SQLITE_CANTOPEN)
    const pool = await openPool({ capacity: maxActive * 2 + 4, directory: cfg.directory, wasmUrl: cfg.wasmUrl } satisfies PoolOpts);
    const mgr = new ScopeManager({
      migrations: cfg.migrations, url: cfg.url, clientId: cfg.clientId, idleMs: cfg.idleMs, maxActive, maxConnecting: cfg.maxConnecting, client: cfg.client,
      openDb: (scope) => pool.open(fileOf(scope)),
      closeDb: (_scope, conn) => conn.close?.(),
    });
    const handles = new Map<string, { h: ScopeHandle; tab: string; off: Array<() => void> }>();
    const obs = new Map<string, { off: () => void; tab: string }>();
    const emit = (e: WorkerEvent) => post(e);

    const call = async (tab: string, c: Op): Promise<any> => {
      const get = (id: string) => { const x = handles.get(id); if (!x) throw new Error(`unknown handle ${id}`); return x.h; };
      switch (c.op) {
        case "use": {
          if (handles.has(c.handle)) return null;
          const h = await mgr.use(c.scope, c.subs, { priority: c.priority });
          const off = [h.onRejected((r) => emit({ tab, ev: "rejected", handle: c.handle, r })), h.onStatus((s) => emit({ tab, ev: "status", handle: c.handle, s })), h.onWindow((info) => emit({ tab, ev: "win", handle: c.handle, info }))];
          handles.set(c.handle, { h, tab, off });
          void h.synced.then(() => emit({ tab, ev: "synced", handle: c.handle }));
          return null;
        }
        case "release": { const x = handles.get(c.handle); if (x) { handles.delete(c.handle); x.off.forEach((f) => f()); x.h.release(); } return null; }
        case "execute": { const r = await get(c.handle).execute(c.sql, c.params); await pool.settled(); return r; }
        case "batch": { const r = await get(c.handle).batch(c.stmts); await pool.settled(); return r; }
        case "query": return get(c.handle).query(c.sql, c.params);
        case "observe": { const off = get(c.handle).observe(c.sql, c.params, (rows) => emit({ tab, ev: "obs", obs: c.obs, rows })); obs.set(c.obs, { off, tab }); return null; }
        case "unobserve": { obs.get(c.obs)?.off(); obs.delete(c.obs); return null; }
        case "subscribe": return get(c.handle).subscribe(c.sub);
        case "unsubscribe": return get(c.handle).unsubscribe(c.id);
        case "info": return get(c.handle).info();
        case "window": return get(c.handle).windowInfo(c.id);
        case "extend": return get(c.handle).extend(c.id, c.more);
        case "shrink": return get(c.handle).shrink(c.id, c.n);
        case "pin": return get(c.handle).pin(c.id, c.on);
        case "space": return get(c.handle).spaceInfo();
        case "vacuum": return get(c.handle).vacuum();
        case "nudge": mgr.nudge(); return null;
        case "dropTab": {
          for (const [id, x] of [...handles]) if (x.tab === tab) { handles.delete(id); x.off.forEach((f) => f()); x.h.release(); }
          for (const [id, x] of [...obs]) if (x.tab === tab) { x.off(); obs.delete(id); }
          return null;
        }
        case "stats": return { open: mgr.open(), ...mgr.stats, poolCapacity: pool.capacity(), poolFiles: pool.fileCount(), files: pool.files(), sqlite: pool.version, storage: pool.kind };
      }
    };

    (self as any).onmessage = async (ev: MessageEvent<WorkerReq>) => {
      const { id, tab, call: c } = ev.data;
      try { post({ id, ok: true, result: await call(tab, c) }); }
      catch (e) { post({ id, ok: false, error: e instanceof Error ? e.message : String(e) }); }
    };
    post({ ready: true, version: pool.version, capacity: pool.capacity() });
  } catch (e) {
    post({ fatal: e instanceof Error ? e.message : String(e) });
  }
}
