/**
 * THROWAWAY test Worker "deltadb-spike-tmp2": the same Worker the local workerd tests use (tests/workerd/worker.ts), behind a random key.
 * workers.dev only, no routes, Durable Objects only, fake data only. Every request needs ?key=<TEST_KEY>; everything else is a 404.
 * `GET /__vars` tells the test runner which deploy (MAX_MIGRATION, BUDGET_MS) is serving.
 */
import inner, { EvolveHub, LeagueHub, SportHub, TodoHub, UserHub } from "../workerd/worker.ts";
export { EvolveHub, LeagueHub, SportHub, TodoHub, UserHub };

interface Env { TEST_KEY?: string; MAX_MIGRATION?: string; BUDGET_MS?: string }

function keyOk(env: Env, got: string | null): boolean {
  if (!env.TEST_KEY || !got) return false;
  const a = new TextEncoder().encode(env.TEST_KEY), b = new TextEncoder().encode(got);
  return a.byteLength === b.byteLength && (crypto.subtle as SubtleCrypto & { timingSafeEqual(a: ArrayBufferView, b: ArrayBufferView): boolean }).timingSafeEqual(a, b);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const u = new URL(req.url);
    if (!keyOk(env, u.searchParams.get("key"))) return new Response("not found", { status: 404 });
    if (u.pathname === "/__vars") return Response.json({ max: env.MAX_MIGRATION ?? null, budget: env.BUDGET_MS ?? null });
    return inner.fetch(req, env as never);
  },
};
