/**
 * The Cloudflare side of the example: one Durable Object per league, one per user, and the Worker in front. In Benchwarmer the Worker
 * is the SvelteKit app (Better Auth verifies the session, then it forwards the upgrade with the verified user id); here a header
 * stands in for that. LOCAL EXAMPLE: nothing in this repository deploys it.
 */
import { DeltaHub, type HubConfig, type Principal } from "../../src/server/hub.ts";
import { leagueConfig, leaguePrincipal, sportConfig, userConfig } from "./config.ts";
import { armAlarm, leagueAlarm, type OutboxRow } from "./jobs.ts";

interface Env { LEAGUE: DurableObjectNamespace<LeagueHub>; USER: DurableObjectNamespace<UserHub>; SPORT: DurableObjectNamespace<SportHub> }

/** The verified user id the Worker in front put on the request (it has checked the session; only the Worker can reach this object). */
const verified = (req: Request) => req.headers.get("x-verified-user") ?? new URL(req.url).searchParams.get("user");

export class LeagueHub extends DeltaHub<Env> {
  // the alarm is armed from data (the timer and outbox tables): `afterCommit` re-arms it after every commit, whoever made it
  config(): HubConfig { return leagueConfig({ onAlarm: leagueAlarm((rows) => this.deliver(rows)), afterCommit: (core) => armAlarm(core) }); }
  /** notifications belong to each person's own scope: one RPC per recipient to that user's Durable Object */
  private async deliver(rows: OutboxRow[]) {
    const byUser = new Map<string, Array<{ t: string; row: Record<string, unknown> }>>();
    for (const r of rows) for (const u of r.user_ids) {
      const list = byUser.get(u) ?? []; byUser.set(u, list);
      list.push({ t: "notification", row: { id: `${r.id}:${u}`, user_id: u, league_id: r.league_id, kind: r.kind, title: r.title, body: r.body, url: r.url, created_at: r.created_at, read_at: null, pushed_at: null } });
    }
    await Promise.all([...byUser].map(([u, rs]) => this.env.USER.getByName(u).ingestRows({ key: `outbox:${rows[0].id}:${u}`, rows: rs })));
  }
  authenticate(req: Request): Principal | null {
    const uid = verified(req);
    if (!uid) return null;
    return leaguePrincipal(this.core.db, uid); // a member of this league, with their role and team; anyone else is refused
  }
}

export class UserHub extends DeltaHub<Env> {
  config(): HubConfig { return userConfig(); }
  authenticate(req: Request): Principal | null {
    const uid = verified(req);
    return uid ? { userId: uid, role: "member" } : null;
  }
}

/** One sport's reference data: read-only for every signed-in user. */
export class SportHub extends DeltaHub<Env> {
  config(): HubConfig { return sportConfig(); }
  authenticate(req: Request): Principal | null { const uid = verified(req); return uid ? { userId: uid, role: "user" } : null; }
}

export default {
  async fetch(req: Request, env: Env) {
    const m = /^\/(league|user|sport)\/([^/]+)\/ws$/.exec(new URL(req.url).pathname);
    if (!m) return new Response("benchwarmer-league example");
    return ({ league: env.LEAGUE, user: env.USER, sport: env.SPORT } as unknown as Record<string, DurableObjectNamespace<LeagueHub>>)[m[1]].getByName(m[2]).fetch(req);
  },
};
