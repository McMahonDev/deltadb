/**
 * An in-process Benchwarmer deployment for client tests: one league hub, one sport hub, one user hub per person, an in-memory network between
 * them and the devices, and `newApp` to start a device (the real client: scope manager, sync engine, reconnect logic).
 */
import type { Conn } from "../../src/core/db.ts";
import { openNodeDb } from "../../src/core/node.ts";
import { createTestHub, type TestHub } from "../../src/server/testing.ts";
import { createApp, type App } from "./app.ts";
import { leaguePrincipal, sportConfig } from "./config.ts";
import { generateSport, type SportData, type SportOpts } from "./sport-generate.ts";
import { HubNetwork } from "./network.ts";
import { createWorld, type World } from "./world.ts";
import type { LeagueOpts } from "./generate.ts";

export interface AppWorld {
  world: World;
  sport: TestHub;
  sportData: SportData;
  net: HubNetwork;
  /** a device of `userId`; its local databases persist across `app.mgr` cooling, like files would */
  newApp(userId: string, deviceId?: string, over?: { idleMs?: number; maxActive?: number }): { app: App; dbs: Map<string, Conn> };
  settle(): Promise<void>;
}

export function createAppWorld(league: LeagueOpts = {}, sport: SportOpts = {}): AppWorld {
  const world = createWorld({ stage: "inseason", teams: 4, rounds: 4, players: 120, playedWeeks: 2, ...league });
  const sportData = generateSport(world.data, sport);
  const sportHub = createTestHub(() => sportConfig());
  for (let i = 0; i < sportData.rows.length; i += 500) sportHub.core.ingestRows({ key: `sport:${i}`, rows: sportData.rows.slice(i, i + 500) });
  const net = new HubNetwork();
  net.routes.set(`league/${world.data.leagueId}`, { hub: world.hub, principal: (u) => leaguePrincipal(world.hub.db, u) });
  net.routes.set("sport/nfl", { hub: sportHub, principal: (u) => (u ? { userId: u, role: "user" } : null) });
  const userRoute = (u: string) => net.routes.get(`user/${u}`) ?? (net.routes.set(`user/${u}`, { hub: world.userHub(u), principal: (who) => (who === u ? { userId: u, role: "member" } : null) }), net.routes.get(`user/${u}`)!);
  return {
    world, sport: sportHub, sportData, net,
    newApp(userId, deviceId = `${userId}-phone`, over = {}) {
      userRoute(userId);
      const dbs = new Map<string, Conn>();
      const app = createApp({
        userId, deviceId, WebSocket: net.WebSocket, now: () => world.hub.clock.now, ...over,
        openDb: (key) => { let c = dbs.get(key); if (!c) { c = openNodeDb(); dbs.set(key, c); } return c; },
        closeDb: () => {}, // keep the database: a cooled scope reopens with what it had
        url: (kind, id) => `ws://hub/${kind}/${id}/ws`,
      });
      return { app, dbs };
    },
    settle: () => net.settle(),
  };
}
