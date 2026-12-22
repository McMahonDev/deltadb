/** Messages between a page and the owner Worker, and between tabs (BroadcastChannel). Plain structured-cloneable objects. */
import type { Rejection, ScopeInfo, Status, Stmt, WindowInfo } from "../api.ts";
import type { Sub } from "../../core/protocol.ts";

export type Op =
  | { op: "use"; handle: string; scope: string; subs: Sub[]; priority?: number }
  | { op: "release"; handle: string }
  | { op: "execute"; handle: string; sql: string; params?: any[] }
  | { op: "batch"; handle: string; stmts: Stmt[] }
  | { op: "query"; handle: string; sql: string; params?: any[] }
  | { op: "observe"; handle: string; obs: string; sql: string; params?: any[] }
  | { op: "unobserve"; obs: string }
  | { op: "subscribe"; handle: string; sub: Sub }
  | { op: "unsubscribe"; handle: string; id: string }
  | { op: "info"; handle: string }
  | { op: "window"; handle: string; id: string }
  | { op: "extend"; handle: string; id: string; more?: number }
  | { op: "shrink"; handle: string; id: string; n: number }
  | { op: "pin"; handle: string; id: string; on?: boolean }
  | { op: "space"; handle: string }
  | { op: "vacuum"; handle: string }
  | { op: "dropTab" }
  | { op: "nudge" }
  | { op: "stats" };

/** page -> worker */
export interface WorkerReq { id: number; tab: string; call: Op }
/** worker -> page */
export type WorkerMsg =
  | { ready: true; version: string; capacity: number }
  | { fatal: string }
  | { id: number; ok: true; result: any }
  | { id: number; ok: false; error: string }
  | WorkerEvent;
export type WorkerEvent = { tab: string; ev: "obs"; obs: string; rows: any[] } | { tab: string; ev: "rejected"; handle: string; r: Rejection } | { tab: string; ev: "status"; handle: string; s: Status } | { tab: string; ev: "synced"; handle: string } | { tab: string; ev: "win"; handle: string; info: WindowInfo };

/** between tabs */
export type Chan =
  | { k: "who"; from: string }
  | { k: "leader"; id: string; gen: number }
  | { k: "beat"; id: string; gen: number }
  | { k: "req"; to: string; from: string; id: number; call: Op }
  | { k: "res"; to: string; id: number; ok: boolean; result?: any; error?: string }
  | { k: "ev"; to: string; ev: WorkerEvent }
  | { k: "ping"; to: string; from: string; n: number }
  | { k: "pong"; to: string; n: number }
  | { k: "hi"; tab: string }
  | { k: "bye"; tab: string };

export type { ScopeInfo };
