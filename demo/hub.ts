/** The demo Worker: one Durable Object per board, plus the static page. LOCAL ONLY (wrangler dev). Nothing here is deployed. */
import { DeltaHub, type HubConfig, type Principal } from "../src/server/hub.ts";
import { migrations } from "./generated.ts";
import { rules } from "./rules.ts";

interface Env { BOARD: DurableObjectNamespace<BoardHub>; ASSETS: Fetcher }

export class BoardHub extends DeltaHub<Env> {
  config(): HubConfig { return { migrations, rules }; }
  // Demo sign-in: ?token=<user>:<role>. A real app verifies a session here and sets the principal from it.
  authenticate(req: Request): Principal | null {
    const [userId, role] = (new URL(req.url).searchParams.get("token") ?? "").split(":");
    return userId ? { userId, role: role || "member" } : null;
  }
}

export default {
  async fetch(req: Request, env: Env) {
    const m = /^\/board\/([\w-]{1,64})\/ws$/.exec(new URL(req.url).pathname);
    if (!m) return env.ASSETS.fetch(req);
    return env.BOARD.getByName(m[1]).fetch(req);
  },
} satisfies ExportedHandler<Env>;
