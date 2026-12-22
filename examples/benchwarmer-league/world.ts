/**
 * An in-process Benchwarmer league for scenarios and tests: one league hub (the same HubCore the Durable Object runs, on node:sqlite)
 * and any number of client devices, each with its own SQLite database, Drizzle over it, and an explicit network you can cut.
 */
import { drizzleFor } from "../../src/client/drizzle.ts";
import { LocalScope } from "../../src/client/local.ts";
import { Loopback, pumpAll } from "../../src/client/loopback.ts";
import { Replica, type Rejection } from "../../src/client/replica.ts";
import { openNodeDb } from "../../src/core/node.ts";
import type { Sub } from "../../src/core/protocol.ts";
import { createTestHub, type TestHub } from "../../src/server/testing.ts";
import { leagueConfig, leaguePrincipal, userConfig } from "./config.ts";
import { generateLeague, type Generated, type LeagueOpts } from "./generate.ts";
import { migrations } from "./generated/league.ts";
import { armAlarm, leagueAlarm, type OutboxRow } from "./jobs.ts";
import { allLeagueSubs } from "./subs.ts";
import * as schema from "./schema.ts";

export interface Device {
  userId: string;
  name: string;
  replica: Replica;
  net: Loopback;
  scope: LocalScope;
  /** Drizzle over this device's local database: reads are local, writes apply at once and sync in the background */
  db: ReturnType<typeof drizzleFor<typeof schema>>;
  rejected: Rejection[];
  online(): boolean;
  offline(): void;
  connect(): void;
}

export interface World {
  hub: TestHub; data: Generated; devices: Device[];
  /** a person's own scope (their notifications land here when the league's outbox is delivered) */
  userHub(userId: string): TestHub;
  /** the time the league's alarm is armed for (what the Durable Object's alarm would be), or null */
  alarmAt(): number | null;
  /** move the clock to the armed alarm (or `to`), run the alarm, and let every device catch up. Returns false when no alarm is armed. */
  fire(to?: number): Promise<boolean>;
  /** run the alarm now without moving the clock (delivers the outbox; timers that are not due yet stay) */
  flush(): Promise<boolean>;
  device(userId: string, name?: string, subs?: Sub[]): Device; settle(): void; ingest(rows: Generated["rows"], key?: string): void }

export function createWorld(opts: LeagueOpts = {}): World {
  const userHubs = new Map<string, TestHub>();
  const userHub = (userId: string) => { let h = userHubs.get(userId); if (!h) { h = createTestHub(() => userConfig()); userHubs.set(userId, h); } return h; };
  // what LeagueHub.deliver does with RPC: each recipient's notifications go to that person's own scope
  const deliver = (rows: OutboxRow[]) => {
    for (const r of rows) for (const u of r.user_ids) userHub(u).core.ingestRows({ key: `outbox:${r.id}:${u}`, rows: [{ t: "notification", row: { id: `${r.id}:${u}`, user_id: u, league_id: r.league_id, kind: r.kind, title: r.title, body: r.body, url: r.url, created_at: r.created_at, read_at: null, pushed_at: null } }] });
  };
  // the Durable Object class (hub.ts) re-arms the alarm in `afterCommit`; so does the test hub
  const hub = createTestHub(() => leagueConfig({ onAlarm: leagueAlarm(deliver), afterCommit: (core) => armAlarm(core) }));
  const data = generateLeague({ teams: 4, rounds: 3, players: 40, ...opts });
  const world: World = {
    hub, data, devices: [], userHub,
    alarmAt: () => (hub.alarms.length ? hub.alarms[hub.alarms.length - 1] : null),
    async fire(to) {
      const at = world.alarmAt();
      if (at === null) return false;
      hub.clock.now = Math.max(hub.clock.now, to ?? at);
      await hub.core.alarm();
      world.settle();
      return true;
    },
    flush: () => world.fire(hub.clock.now),
    settle: () => pumpAll(...world.devices.map((d) => d.net)),
    ingest(rows, key) { for (let i = 0; i < rows.length; i += 500) hub.core.ingestRows({ key: key ? `${key}:${i}` : undefined, rows: rows.slice(i, i + 500) }); },
    device(userId, name = "phone", subs = allLeagueSubs()) {
      const principal = leaguePrincipal(hub.db, userId);
      if (!principal) throw new Error(`${userId} is not a member of this league`);
      const clientId = `${userId}-${name}`;
      let n = 0;
      const replica = new Replica({ db: openNodeDb(), migrations, clientId, subs, uuid: () => `${clientId}-b${++n}`, now: () => hub.clock.now });
      const net = new Loopback(hub, replica, principal);
      const scope = new LocalScope(null, replica);
      const d: Device = {
        userId, name, replica, net, scope, db: drizzleFor(scope, { schema }), rejected: [],
        online: () => net.online, offline: () => net.disconnect(), connect: () => { net.connect(); net.pump(); },
      };
      replica.onRejected((r) => d.rejected.push(r));
      world.devices.push(d);
      d.connect();
      world.settle();
      return d;
    },
  };
  world.ingest(data.rows, "seed");
  armAlarm(hub.core);
  return world;
}
