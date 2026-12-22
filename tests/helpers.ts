import { Replica } from "../src/client/replica.ts";
import { Loopback } from "../src/client/loopback.ts";
import { openNodeDb } from "../src/core/node.ts";
import type { Sub } from "../src/core/protocol.ts";
import type { HubConfig, Principal } from "../src/server/core.ts";
import { createTestHub, type TestHub } from "../src/server/testing.ts";
import { migrations } from "./fixtures/todo/generated.ts";
import { rules } from "./fixtures/todo/rules.ts";

export const alice: Principal = { userId: "alice", role: "member" };
export const bob: Principal = { userId: "bob", role: "member" };
export const root: Principal = { userId: "root", role: "admin" };

export const todoConfig = (extra: Partial<HubConfig> = {}): HubConfig => ({ migrations, rules, ...extra });
export const todoHub = (extra: Partial<HubConfig> = {}): TestHub => createTestHub(() => todoConfig(extra));

export const mySubs = (): Sub[] => [{ id: "lists", table: "list" }, { id: "tasks", table: "task" }, { id: "notes", table: "note" }, { id: "conflicts", table: "dd_conflict" }];

let n = 0;
export function newClient(hub: TestHub, principal: Principal, opts: { subs?: Sub[]; clientId?: string; auto?: boolean; connect?: boolean; claimSchema?: number } = {}) {
  const db = openNodeDb();
  let ids = 0;
  const clientId = opts.clientId ?? `${principal.userId}-${++n}`;
  const replica = new Replica({ db, migrations, clientId, subs: opts.subs ?? mySubs(), claimSchema: opts.claimSchema, uuid: () => `${clientId}-b${++ids}`, now: () => hub.clock.now });
  const net = new Loopback(hub, replica, principal, { auto: opts.auto });
  if (opts.connect !== false) { net.connect(); net.pump(); }
  return { replica, net, db, clientId };
}
export const rowsOf = (r: Replica, sql: string, params: any[] = []) => r.all(sql, params);
export const J = (x: unknown) => JSON.stringify(x);
