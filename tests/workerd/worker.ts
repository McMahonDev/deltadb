/** A Worker hosting two hubs for the workerd integration tests. LOCAL ONLY (wrangler dev): nothing here is deployed. */
import { DeltaHub, type HubConfig, type Principal } from "../../src/server/hub.ts";
import { migrations as todoMigrations } from "../fixtures/todo/generated.ts";
import { rules as todoRules } from "../fixtures/todo/rules.ts";
import { migrations as evolveMigrations } from "../fixtures/evolve/generated.ts";
import { schema as evolveSchema } from "../fixtures/evolve/schema.ts";
import { defineRules } from "../../src/schema/index.ts";
import { LeagueHub, SportHub, UserHub } from "../../examples/benchwarmer-league/hub.ts";
import { MailHub } from "../../examples/mail-proving-ground/hub.ts";

export { LeagueHub, SportHub, UserHub, MailHub };

interface Env { TODO: DurableObjectNamespace<TodoHub>; EVOLVE: DurableObjectNamespace<EvolveHub>; LEAGUE: DurableObjectNamespace<LeagueHub>; USER: DurableObjectNamespace<UserHub>; SPORT: DurableObjectNamespace<SportHub>; MAIL: DurableObjectNamespace<MailHub>; MAX_MIGRATION?: string; BUDGET_MS?: string; ALERTS?: string }

const auth = (req: Request): Principal | null => {
  const [userId, role] = (new URL(req.url).searchParams.get("token") ?? "").split(":");
  return userId ? { userId, role: role || "member" } : null;
};

export class TodoHub extends DeltaHub<Env> {
  config(): HubConfig { return { migrations: todoMigrations, rules: todoRules }; }
  authenticate(req: Request) { return auth(req); }
}

const evolveRules = defineRules(evolveSchema, { team: { read: true, clientWrites: true }, member: { read: true, clientWrites: true } });
export class EvolveHub extends DeltaHub<Env> {
  config(): HubConfig {
    const max = Number(this.env.MAX_MIGRATION ?? 99);
    // MAX_MIGRATION simulates "which deploy is running": the Durable Object's data outlives deploys, like in production
    return { migrations: evolveMigrations.filter((m) => m.idx <= max), rules: evolveRules, limits: this.env.BUDGET_MS ? { migrationBudgetMs: Number(this.env.BUDGET_MS) } : {} };
  }
  authenticate(req: Request) { return auth(req); }
}

export default {
  async fetch(req: Request, env: Env) {
    const u = new URL(req.url);
    const m = /^\/(todo|evolve|league|user|sport|mail)\/([^/]+)\/(ws|rpc)(?:\/(\w+))?$/.exec(u.pathname);
    if (!m) return new Response("deltadb workerd test worker");
    const ns = ({ todo: env.TODO, evolve: env.EVOLVE, league: env.LEAGUE, user: env.USER, sport: env.SPORT, mail: env.MAIL } as unknown as Record<string, DurableObjectNamespace<TodoHub>>)[m[1]];
    const stub = ns.getByName(m[2]);
    if (m[3] === "ws") {
      if (m[1] === "league" || m[1] === "user" || m[1] === "sport" || m[1] === "mail") {
        // what the Worker in front of a league does: it has verified the session, and passes the user id on in a header only it can set
        const fwd = new Request(req); fwd.headers.set("x-verified-user", u.searchParams.get("token") ?? u.searchParams.get("user") ?? ""); fwd.headers.delete("x-forwarded-user");
        return stub.fetch(fwd);
      }
      return stub.fetch(req);
    }
    // what a trusted Worker does over RPC with the stub (no auth here: local test only)
    const body: any = req.method === "POST" ? await req.json() : {};
    try {
      switch (m[4]) {
        case "ingest": return Response.json(await stub.ingest(body));
        case "ingestRows": return Response.json(await stub.ingestRows(body));
        case "import": return Response.json(await stub.importBatch(body));
        case "importCursor": return Response.json(await stub.importCursor(body.job));
        case "stats": return Response.json(await stub.stats(body.tables));
        case "export": return Response.json(await stub.exportRows(body));
        case "query": return Response.json(await stub.query(body.sql, body.params));
        case "info": return Response.json(await stub.info());
        case "ingestMessages": return Response.json(await (stub as any).ingestMessages(body.key, body.rows));
        case "ingestAccounts": return Response.json(await (stub as any).ingestAccounts(body.key, body.t, body.rows));
        case "search": return Response.json(await (stub as any).search(body.q, body.limit));
        case "disconnect": return Response.json(await stub.disconnectUser(body.userId));
        case "compact": return Response.json(await stub.compact());
        case "step": return Response.json(await stub.migrateStep(body));
        case "cost": return Response.json(await stub.pendingMigrationCost());
        default: return new Response("?", { status: 404 });
      }
    } catch (e) { return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }); }
  },
};
