/** The client library's public surface (Node, tests, a Worker). The browser entry is `deltadb/client/web`; Drizzle is `deltadb/client/drizzle`. */
export { DeltaClient, type ClientOpts, type ConnState } from "./client.ts";
export { Replica, type ReplicaOpts, type Rejection, type Status, type WindowInfo, type SpaceInfo, type VacuumResult } from "./replica.ts";
export { LocalScope } from "./local.ts";
export { ScopeManager, type ScopeManagerOpts } from "./scopes.ts";
export type { DeltaDb, ScopeHandle, ScopeInfo, Stmt } from "./api.ts";
export { drizzleFor } from "./drizzle.ts";
export type { Sub } from "../core/protocol.ts";
