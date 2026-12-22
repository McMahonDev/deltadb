/** LocalScope: the DeltaDb API over a DeltaClient/Replica whose database lives in this thread. */
import type { Row } from "../core/db.ts";
import { mayWrite, type DeltaDb, type ScopeInfo, type Stmt } from "./api.ts";
import type { DeltaClient } from "./client.ts";
import { readSet, type Rejection, type Replica, type SpaceInfo, type Status, type VacuumResult, type WindowInfo } from "./replica.ts";

export class LocalScope implements DeltaDb {
  readonly replica: Replica;
  constructor(readonly client: DeltaClient | null, replica?: Replica) {
    this.replica = replica ?? client!.replica;
  }

  /** Synchronous variants for code that runs next to the database (workers, Node scripts, tests). */
  executeSync(sql: string, params: any[] = []): any[][] {
    const db = this.replica.db;
    return mayWrite(sql) ? this.replica.write(() => db.values(sql, params)) : db.values(sql, params);
  }
  batchSync(stmts: Stmt[]): any[][][] {
    const db = this.replica.db;
    return this.replica.write(() => stmts.map((s) => db.values(s.sql, s.params ?? [])));
  }

  async execute(sql: string, params: any[] = []) { return this.executeSync(sql, params); }
  async batch(stmts: Stmt[]) { return this.batchSync(stmts); }
  async query<T = Row>(sql: string, params: any[] = []) { return this.replica.all<T>(sql, params); }

  observe<T = Row>(sql: string, params: any[] = [], cb: (rows: T[]) => void) {
    const db = this.replica.db;
    const tables = readSet(db, sql);
    let scheduled = false, stopped = false;
    const run = () => { scheduled = false; if (!stopped) cb(db.all<T>(sql, params)); };
    // invalidations of one burst (a batch touching three tables, a frame carrying many rows) re-run the query once
    const off = this.replica.onChange((changed) => { if (!scheduled && tables.some((t) => changed.has(t))) { scheduled = true; queueMicrotask(run); } });
    queueMicrotask(run); scheduled = true;
    return () => { stopped = true; off(); };
  }

  async subscribe(sub: Parameters<Replica["addSub"]>[0]) {
    this.replica.addSub(sub);
    // resolves when the slice's rows are local: the replica marks it synced once its subsync arrived (immediately if offline: the
    // slice is requested at the next connect and local rows already there stay readable)
    await new Promise<void>((resolve) => {
      const done = () => this.replica.status !== "live" || this.replica.isSynced(sub.id);
      if (done()) return resolve();
      const off = this.replica.onSynced(() => { if (done()) { off(); resolve(); } });
      const off2 = this.replica.onStatus(() => { if (done()) { off2(); off(); resolve(); } });
    });
  }
  async unsubscribe(id: string) { this.replica.removeSub(id); }

  async windowInfo(id: string): Promise<WindowInfo | null> { return this.replica.windowInfo(id); }
  async extend(id: string, more?: number) { return this.replica.extend(id, more); }
  async shrink(id: string, n: number) { this.replica.shrink(id, n); }
  async pin(id: string, on = true) { this.replica.pin(id, on); }
  async spaceInfo(): Promise<SpaceInfo> { return this.replica.spaceInfo(); }
  async vacuum(): Promise<VacuumResult> { return this.replica.vacuum(); }
  onWindow(cb: (info: WindowInfo) => void) { return this.replica.onWindow((id) => { const i = this.replica.windowInfo(id); if (i) cb(i); }); }

  async info(): Promise<ScopeInfo> { return this.infoSync(); }
  infoSync(): ScopeInfo { const r = this.replica; return { status: r.status, lastSeq: r.lastSeq, pending: r.pendingBatches(), schema: r.schemaIdx(), online: r.status !== "offline" }; }
  onRejected(cb: (r: Rejection) => void) { return this.replica.onRejected(cb); }
  onStatus(cb: (s: Status) => void) { return this.replica.onStatus(cb); }
}
