/**
 * THROWAWAY test Worker "deltadb-spike-tmp" (workers.dev only, no routes, no D1/R2/KV, fake data only).
 * Serves the same hub + probe code the local spikes use so the results can be compared one to one.
 * Every request needs ?key=<TEST_KEY> (a random value passed at deploy time with --var); everything else is a 404.
 */
import hub, { LeagueHub } from "../hub-worker/worker.ts";
import probe, { Probe } from "../do-probe/worker.ts";
export { LeagueHub, Probe };

interface Env { TEST_KEY?: string }

async function keyOk(env: Env, got: string | null): Promise<boolean> {
  if (!env.TEST_KEY || !got) return false;
  const a = new TextEncoder().encode(env.TEST_KEY), b = new TextEncoder().encode(got);
  return a.byteLength === b.byteLength && (crypto.subtle as SubtleCrypto & { timingSafeEqual(a: ArrayBufferView, b: ArrayBufferView): boolean }).timingSafeEqual(a, b);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const u = new URL(req.url);
    if (!(await keyOk(env, u.searchParams.get("key")))) return new Response("not found", { status: 404 });
    if (u.pathname.startsWith("/ws/") || u.pathname.startsWith("/admin/")) return hub.fetch(req, env as never);
    return probe.fetch(req, env as never);
  },
};
