/**
 * The async API an app programs against. Three implementations share it: LocalScope (the database lives in this thread: Node,
 * tests, a Worker), and the browser's RemoteScope (the database lives in the one tab that owns it, see web/). Reads and writes are
 * plain SQL (or Drizzle through `drizzleFor`); a write is applied to the local database at once and synced in the background.
 */
import type { Row } from "../core/db.ts";
import type { Sub } from "../core/protocol.ts";
import type { Rejection, SpaceInfo, Status, VacuumResult, WindowInfo } from "./replica.ts";

export type { Rejection, SpaceInfo, Status, Sub, VacuumResult, WindowInfo };
export interface Stmt { sql: string; params?: any[] }

export interface ScopeInfo {
  status: Status;
  /** hub commit seq this database has caught up to */
  lastSeq: number | null;
  /** batches written locally and not yet confirmed by the hub */
  pending: number;
  schema: number;
  online: boolean;
}

export interface DeltaDb {
  /** Run one statement and return rows as value arrays. A write (INSERT/UPDATE/DELETE) is applied locally and queued for the hub. */
  execute(sql: string, params?: any[]): Promise<any[][]>;
  /** Run statements as ONE atomic write (one batch on the hub). Returns each statement's rows. */
  batch(stmts: Stmt[]): Promise<any[][][]>;
  /** Read rows as objects. */
  query<T = Row>(sql: string, params?: any[]): Promise<T[]>;
  /** Re-deliver the query's rows whenever a table it reads changes (local write or hub change). The first delivery follows promptly. */
  observe<T = Row>(sql: string, params: any[] | undefined, cb: (rows: T[]) => void): () => void;
  /** Hold one more slice of the scope (lazy loading); resolves when its rows are local. */
  subscribe(sub: Sub): Promise<void>;
  unsubscribe(id: string): Promise<void>;
  /** A window held by this scope (a `subscribe` with `window`): how many rows, where it ends, how many lie beyond. */
  windowInfo(id: string): Promise<WindowInfo | null>;
  /** Ask for more rows beyond the window's end (default: its page). False when nothing was asked (offline, complete, a request already in flight). */
  extend(id: string, more?: number): Promise<boolean>;
  /** Make the window n rows again; the rows beyond leave the local database. */
  shrink(id: string, n: number): Promise<void>;
  /** Hold every matching row ("keep everything"; the window grows page by page until complete) or stop doing so. */
  pin(id: string, on?: boolean): Promise<void>;
  /** Size of the local database file and the free part of it (what a big trim leaves behind). */
  spaceInfo(): Promise<SpaceInfo>;
  /** Rebuild the FTS5 indexes and VACUUM the local database: call after `unpin`, `shrink` or releasing a big slice, when the user is not waiting. */
  vacuum(): Promise<VacuumResult>;
  /** A window's state changed (rows arrived, it grew or shrank, a request started or ended). */
  onWindow(cb: (info: WindowInfo) => void): () => void;
  info(): Promise<ScopeInfo>;
  /** Conflict and validation rejections of this device's writes (the write was rolled back locally). */
  onRejected(cb: (r: Rejection) => void): () => void;
  onStatus(cb: (s: Status) => void): () => void;
}

/** A scope obtained from a ScopeManager: use it, then release it (the scope may stay warm for a while). */
export interface ScopeHandle extends DeltaDb {
  readonly key: string;
  /** resolves when the first sync with the hub completed (it may never, offline: local data is readable regardless) */
  readonly synced: Promise<void>;
  release(): void;
}

const WRITE = /\b(insert|update|delete|replace)\b/i;
/** Does this statement possibly write? (Running a read as a write is harmless: it journals nothing and queues nothing.) */
export const mayWrite = (sql: string) => WRITE.test(sql);
