/** Spike worker: a Benchwarmer-shaped LeagueHub on the prototype DeltaHub. LOCAL ONLY. */
import { DeltaHub, Reject, type HubConfig, type PolicyCtx, type Principal } from "../../src/server/hub.ts";
import { eq, or } from "../../src/core/predicate.ts";
import { migrations as allMigrations } from "./migrations.gen.ts";

interface Env { LEAGUE: DurableObjectNamespace<LeagueHub>; MAX_MIGRATION?: string }

const isCommish = (p: Principal) => p.role === "commissioner";

/** "Draft a player": a plain INSERT into draft_pick. The invariants are SQL constraints plus this small policy. */
function draftPickPolicy(c: PolicyCtx): true | string {
  if (c.op !== "i") return "picks are append-only";
  const a = c.after!;
  const d = c.db.all<any>(`SELECT * FROM draft WHERE id = ?`, [a.draft_id])[0];
  if (!d) return "no such draft";
  if (d.status !== "live") return "the draft is not live";
  if (a.overall !== d.current_pick) return `it is pick ${d.current_pick}, not ${a.overall}`;
  const order = JSON.parse(d.order) as string[];
  if (order[(a.overall - 1) % order.length] !== a.team_id) return "that team is not on the clock";
  if (!isCommish(c.principal) && c.principal.teamId !== a.team_id) return "not your team";
  if (a.picked_by !== c.principal.userId) return "picked_by must be you";
  return true;
}
/** Server-derived writes in the SAME commit: advance the clock, add the roster entry. Clients see them as ordinary diffs. */
function afterPick(c: PolicyCtx) {
  const a = c.after!;
  c.db.run(`UPDATE draft SET current_pick = current_pick + 1 WHERE id = ?`, [a.draft_id]);
  c.db.run(`INSERT INTO roster_entry(id, league_id, team_id, player_id, slot, acquired_via, acquired_at) VALUES (?, ?, ?, ?, 'BN', 'draft', ?)`, [`${a.league_id}:${a.player_id}`, a.league_id, a.team_id, a.player_id, a.picked_at]);
}

export class LeagueHub extends DeltaHub<Env> {
  config(): HubConfig {
    const max = Number(this.env.MAX_MIGRATION ?? 99);
    return {
      // MAX_MIGRATION simulates "which deploy is running": the persisted DO state outlives deploys, like in production
      migrations: allMigrations.filter((m) => m.idx <= max),
      // a Worker in front verified the token and chose the scope (the league); here a token is just user:role:team
      authenticate(req) {
        const u = new URL(req.url);
        const [userId, role, teamId] = (u.searchParams.get("token") ?? "").split(":");
        return userId ? { userId, role: role || "manager", teamId: teamId || null } : null;
      },
      tables: {
        player: {},
        league_member: {},
        draft: {},
        fantasy_team: { clientWrites: true, writable: ["name", "abbr"], policy: (c) => (isCommish(c.principal) || c.principal.teamId === c.before?.id ? true : "not your team") },
        roster_entry: {
          clientWrites: true,
          writable: ["slot", "team_id", "player_id", "acquired_at", "league_id", "acquired_via", "note"],
          policy: (c) => {
            if (isCommish(c.principal)) return true;
            if (c.op === "u" && c.principal.teamId === c.before!.team_id) return true;
            return "only the manager of this team (or the commissioner) may change its roster";
          },
        },
        draft_pick: { clientWrites: true, policy: draftPickPolicy, onWrite: (c) => { if (c.op === "i") afterPick(c); } },
        // step1 table: a private-ish table to demonstrate a row-level READ policy (own team only, commissioner sees all)
        lineup_lock: { read: (p) => (isCommish(p) ? { all: true } : or(eq("team_id", p.teamId ?? "-"))) },
      },
    };
  }
}

export default {
  async fetch(req: Request, env: Env) {
    const u = new URL(req.url);
    const m = /^\/(ws|admin)\/([^/]+)(?:\/(\w+))?$/.exec(u.pathname);
    if (!m) return new Response("deltadb hub spike");
    const stub = env.LEAGUE.getByName(m[2]);
    if (m[1] === "ws") return stub.fetch(req);
    // admin endpoints = what a trusted ingest Worker would do over RPC. No auth: local spike only.
    const body: any = req.method === "POST" ? await req.json() : {};
    switch (m[3]) {
      case "ingest": return Response.json(await stub.ingest(body));
      case "import": return Response.json(await stub.importBatch(body));
      case "stats": return Response.json(await stub.stats(body.tables));
      case "query": return Response.json(await stub.query(body.sql, body.params));
      case "info": return Response.json(await stub.info());
      default: return new Response("?", { status: 404 });
    }
  },
};
export { Reject };
