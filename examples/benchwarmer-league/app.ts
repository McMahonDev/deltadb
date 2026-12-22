/**
 * The Benchwarmer client on deltadb, headless: one `ScopeManager` hosts the three kinds of scope (a league, a sport, a user), opens each
 * LAZILY when a screen first needs it and lets it cool when no screen does. A screen is a name from screens.ts; opening it subscribes to
 * its slices and returns the scopes it holds plus the typed actions bound to this user and team.
 *
 *   const app = createApp({ userId, deviceId, openDb, url, WebSocket });
 *   const s = await app.open("lineup", { seasonId, period: 3 }, { league: "lg1", sport: "nfl" });
 *   await s.actions.lineup.move(playerId, "FLEX");
 *   s.release();
 */
import type { Conn } from "../../src/core/db.ts";
import type { ScopeHandle } from "../../src/client/api.ts";
import { drizzleFor } from "../../src/client/drizzle.ts";
import { ScopeManager, type ScopeManagerOpts } from "../../src/client/scopes.ts";
import { leagueActions, userActions, type LeagueActions, type UserActions } from "./actions.ts";
import { migrations as leagueMigrations } from "./generated/league.ts";
import { migrations as sportMigrations } from "./generated/sport.ts";
import { migrations as userMigrations } from "./generated/user.ts";
import { screens, type Needs, type ScreenName } from "./screens.ts";
import * as leagueTables from "./schema.ts";
import * as userTables from "./user-schema.ts";

export type Kind = "league" | "sport" | "user";
export const scopeKey = (kind: Kind, id: string) => `${kind}:${id}`;
const kindOf = (key: string) => key.slice(0, key.indexOf(":")) as Kind;

export interface AppOpts {
  userId: string;
  deviceId: string;
  openDb(key: string): Promise<Conn> | Conn;
  closeDb?(key: string, conn: Conn): Promise<void> | void;
  /** where the hub of a scope listens (the app adds `?user=` in this example; a real app adds its session token) */
  url(kind: Kind, id: string): string;
  WebSocket?: typeof WebSocket;
  idleMs?: number;
  maxActive?: number;
  now?(): number;
  uuid?(): string;
  client?: ScopeManagerOpts["client"];
}

export interface Opened {
  league?: ScopeHandle;
  sport?: ScopeHandle;
  user?: ScopeHandle;
  /** typed writes: `actions.league` needs the league scope open; `actions.user` the user scope */
  actions: { league?: LeagueActions; user?: UserActions };
  release(): void;
}

export function createApp(o: AppOpts) {
  const now = o.now ?? (() => Date.now());
  let n = 0;
  const uuid = o.uuid ?? (() => `${o.deviceId}-${++n}-${Math.random().toString(36).slice(2, 8)}`);
  const mgr = new ScopeManager({
    migrations: (key) => ({ league: leagueMigrations, sport: sportMigrations, user: userMigrations })[kindOf(key)],
    openDb: o.openDb, closeDb: o.closeDb,
    url: (key) => `${o.url(kindOf(key), key.slice(key.indexOf(":") + 1))}?user=${encodeURIComponent(o.userId)}`,
    clientId: (key) => `${o.deviceId}:${key}`,
    idleMs: o.idleMs, maxActive: o.maxActive,
    client: { ...(o.WebSocket ? { WebSocket: o.WebSocket } : {}), backoff: { minMs: 20, maxMs: 200 }, keepaliveMs: 0, ...o.client },
  });

  /** Open a screen: subscribe to its slices in each scope it needs, league first (it is what the person is looking at). */
  async function open<N extends ScreenName>(name: N, params: Parameters<(typeof screens)[N]>[0], ids: Partial<Record<Kind, string>>): Promise<Opened> {
    const needs: Needs = (screens[name] as (p: unknown) => Needs)(params);
    const handles: Partial<Record<Kind, ScopeHandle>> = {};
    for (const [kind, priority] of [["league", 10], ["sport", 5], ["user", 1]] as const) {
      const subs = needs[kind];
      if (!subs) continue;
      const id = ids[kind] ?? (kind === "user" ? o.userId : undefined);
      if (!id) throw new Error(`screen ${name} needs a ${kind} scope id`);
      handles[kind] = await mgr.use(scopeKey(kind, id), subs, { priority });
    }
    const actions: Opened["actions"] = {};
    if (handles.league) {
      const h = handles.league;
      const member = (await h.query<{ team_id: string | null }>(`SELECT team_id FROM league_member WHERE user_id = ?`, [o.userId]))[0];
      actions.league = leagueActions({ db: drizzleFor(h, { schema: leagueTables }), userId: o.userId, teamId: member?.team_id ?? null, leagueId: ids.league!, now, uuid });
    }
    if (handles.user) actions.user = userActions({ db: drizzleFor(handles.user, { schema: userTables }), userId: o.userId, teamId: null, leagueId: "", now, uuid });
    let done = false;
    return { ...handles, actions, release() { if (done) return; done = true; for (const h of Object.values(handles)) h?.release(); } };
  }
  return { mgr, open };
}
export type App = ReturnType<typeof createApp>;
