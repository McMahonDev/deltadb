/**
 * THROWAWAY test Worker "deltadb-spike-tmp3": only the sport hub, behind a random key (workers.dev only, no routes, Durable Objects only, fake
 * data only). Every request needs ?key=<TEST_KEY>; everything else is a 404. WebSockets: /sport/<id>/ws?user=<u>; trusted calls: /sport/<id>/rpc/<op>.
 */
import { SportHub } from "../../examples/benchwarmer-league/hub.ts";
export { SportHub };

interface Env { SPORT: DurableObjectNamespace<SportHub>; TEST_KEY?: string }

function keyOk(env: Env, got: string | null): boolean {
  if (!env.TEST_KEY || !got) return false;
  const a = new TextEncoder().encode(env.TEST_KEY), b = new TextEncoder().encode(got);
  return a.byteLength === b.byteLength && (crypto.subtle as SubtleCrypto & { timingSafeEqual(a: ArrayBufferView, b: ArrayBufferView): boolean }).timingSafeEqual(a, b);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const u = new URL(req.url);
    if (!keyOk(env, u.searchParams.get("key"))) return new Response("not found", { status: 404 });
    const m = /^\/sport\/([^/]+)\/(ws|rpc)(?:\/(\w+))?$/.exec(u.pathname);
    if (!m) return new Response("not found", { status: 404 });
    const stub = env.SPORT.getByName(m[1]);
    if (m[2] === "ws") {
      const fwd = new Request(req); fwd.headers.set("x-verified-user", u.searchParams.get("user") ?? ""); fwd.headers.delete("x-forwarded-user");
      return stub.fetch(fwd);
    }
    const body: any = req.method === "POST" ? await req.json() : {};
    try {
      switch (m[3]) {
        case "ingest": return Response.json(await stub.ingest(body));
        case "ingestRows": return Response.json(await stub.ingestRows(body));
        case "info": return Response.json(await stub.info());
        case "stats": return Response.json(await stub.stats(body.tables));
        case "query": return Response.json(await stub.query(body.sql, body.params));
        default: return new Response("?", { status: 404 });
      }
    } catch (e) { return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }); }
  },
};
