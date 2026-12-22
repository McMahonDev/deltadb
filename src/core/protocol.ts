/**
 * The wire contract (PROTOCOL.md) as TypeScript types and constants. Used by the hub, the clients and the conformance runners;
 * a Swift client mirrors these shapes (frame-level vectors in conformance/frames check it).
 */
import type { Row } from "./db.ts";
import type { Expr } from "./predicate.ts";
import type { Bound, WinState, WireWindow } from "./window.ts";

export type { Bound, WinState, WireWindow };

export const PROTOCOL_VERSION = 1;

/** WebSocket close codes the hub uses (PROTOCOL.md section 2). */
export const CLOSE = {
  normal: 1000,
  unsupportedData: 1003,
  unsupportedVersion: 4400,
  upgradeRequired: 4401,
  serverBehind: 4402,
  forbidden: 4403,
  resyncRequired: 4408,
  rateLimited: 4429,
  maintenance: 4503,
} as const;

/** Why a batch was rejected (`ack.reason`, `dd_conflict.reason`). */
export type Reason =
  | "stale_base" | "not_found" | "dependency" | "unique" | "check" | "fk" | "notnull" | "sql"
  | "policy" | "forbidden" | "forbidden_column" | "unknown_table" | "bad_value" | "too_large" | "expired" | "internal";

/** A row-level operation inside a write batch. */
export interface WireOp {
  /** table */ t: string;
  /** primary key (text) */ k: string;
  /** insert | update | delete */ o: "i" | "u" | "d";
  /** insert: the full row */ row?: Row;
  /** update: only the changed columns */ set?: Row;
  /** the version this client last saw; null when inserting or when `after` is used */ base: number | null;
  /** base is "the version produced by my earlier batch" */ after?: string;
}

/** A slice: the rows of `table` matching `where`; with `window`, only the first rows of an order (DESIGN 23). */
export interface Sub { id: string; table: string; where?: Expr; window?: WireWindow }

/** A row as it is after a commit, from the point of view of one socket: `d` null means "not in your slice (any more)". */
export interface RowChange { t: string; k: string; v: number; d: Row | null }

// ---- client -> hub ------------------------------------------------------------------------------------------------------
export interface HelloFrame { t: "hello"; v: number; clientId: string; schema: number; lastSeq: number | null; epoch: string | null; subs: Sub[] }
export interface WriteFrame { t: "write"; id: string; at: number; ops: WireOp[] }
export interface SubFrame { t: "sub"; sub: Sub }
export interface UnsubFrame { t: "unsub"; id: string }
/** Grow a window by up to `more` rows beyond its bound. */
export interface ExtendFrame { t: "extend"; id: string; more: number }
/** The client dropped every row of the window beyond `bound` and narrows it. */
export interface ReboundFrame { t: "rebound"; id: string; bound: Bound }
export type ClientFrame = HelloFrame | WriteFrame | SubFrame | UnsubFrame | ExtendFrame | ReboundFrame;

// ---- hub -> client ------------------------------------------------------------------------------------------------------
export interface SyncFrame { t: "sync"; mode: "snapshot" | "delta"; epoch: string; seq: number; schema: number; reset?: boolean; changes: RowChange[]; done: boolean; /** on the last frame: the resolved bound and the rows beyond it, of every window sub held */ wins?: WinState[] }
export interface SubSyncFrame { t: "subsync"; id: string; mode: "snapshot"; epoch: string; seq: number; schema: number; changes: RowChange[]; done: boolean; /** window subs, on the last frame */ bound?: Bound | null; remaining?: number }
export interface ChangeFrame { t: "change"; seq: number; changes: RowChange[]; ack?: { id: string; ok: true } }
export interface AckFrame { t: "ack"; id: string; ok: boolean; seq: number; duplicate?: boolean; reason?: Reason; detail?: string; opIndex?: number; conflict?: string }
export interface ErrorFrame { t: "error"; code: string; message: string; need?: number }
export interface SubErrFrame { t: "suberr"; id: string; code: string }
export type ServerFrame = SyncFrame | SubSyncFrame | ChangeFrame | AckFrame | ErrorFrame | SubErrFrame;

/** Hub limits (abuse protection). Defaults in HubLimits below; every one is configurable per hub. */
export interface HubLimits {
  /** ops in one write batch */ maxOpsPerBatch: number;
  /** bytes of one write frame */ maxBatchBytes: number;
  /** subscriptions per socket */ maxSubs: number;
  /** write frames per second per socket (token bucket, burst = 2x) */ writesPerSecond: number;
  /** milliseconds of idempotency memory for batch outcomes (decision 8: 30 days) */ batchRetentionMs: number;
  /** wake-migration budget in estimated CPU ms; above it the hub refuses and alerts instead of risking the CPU limit (DESIGN 10.2) */ migrationBudgetMs: number;
  /** estimated microseconds to copy one row during a table rebuild (MEASURED 4.4 in production, 0.9 local) */ rebuildUsPerRow: number;
  /** rows per snapshot frame (a frame is one WebSocket message; keep it well under the platform's message limit) */ snapshotChunk: number;
  /** rows per delta frame */ deltaChunk: number;
  /** a snapshot or delta frame is also closed once its rows reach about this many characters, so wide rows do not make one huge message; a single row is never split */ frameBytes: number;
  /** rows one window request (open, extend, a window resolved again after a reset) may return; also the cap of a window's `limit` */ maxWindowRows: number;
  /** `extend` frames per second per socket (token bucket, burst = 2x) */ extendsPerSecond: number;
}
export const DEFAULT_LIMITS: HubLimits = {
  maxOpsPerBatch: 500,
  maxBatchBytes: 1 << 20,
  maxSubs: 32,
  writesPerSecond: 20,
  batchRetentionMs: 30 * 24 * 3600 * 1000,
  migrationBudgetMs: 10_000,
  rebuildUsPerRow: 5,
  snapshotChunk: 500,
  deltaChunk: 2000,
  frameBytes: 1 << 20,
  maxWindowRows: 2000,
  extendsPerSecond: 5,
};
