/**
 * The Cloudflare adapter: one SQLite-backed Durable Object per scope (a league, a user, a mailbox). All logic lives in HubCore
 * (core.ts); this class only connects it to the platform: the WebSocket Hibernation API, `storage.sql`, `transactionSync`, alarms.
 *
 *   export class LeagueHub extends DeltaHub<Env> {
 *     config() { return { migrations, rules }; }
 *     authenticate(req) { return verify(req); }
 *   }
 */
import { DurableObject } from "cloudflare:workers";
import { doDb, type Db, type Row } from "../core/db.ts";
import { CLOSE } from "../core/protocol.ts";
import { HubCore, type Att, type HubConfig, type HubHost, type HubSocket, type Principal } from "./core.ts";

export { Reject } from "../schema/index.ts";
export type { HubConfig, Principal };

export abstract class DeltaHub<Env = unknown> extends DurableObject<Env> {
  protected core!: HubCore;
  private wrappers = new WeakMap<WebSocket, HubSocket>();

  /** Migrations (from `deltadb generate`) and rules (from `defineRules`). Called once per wake. */
  abstract config(): HubConfig;
  /** Who is connecting? Return null to refuse (401). Runs in the Durable Object, before the socket is accepted. */
  abstract authenticate(req: Request): Promise<Principal | null> | Principal | null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // keepalive that does not wake a hibernated object and is not billed as duration: the client sends the text "ping"
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    const db = doDb(ctx.storage.sql);
    const host: HubHost = {
      db,
      tx: (fn) => ctx.storage.transactionSync(fn),
      sockets: () => ctx.getWebSockets().map((ws) => this.wrap(ws)),
      now: () => Date.now(),
      uuid: () => crypto.randomUUID(),
      // Durable Object SQLite starts with foreign_keys=ON, but a migration has to switch it off for Drizzle's table rebuilds, and the
      // pragma can only be switched back ON before the first write of an event (MEASURED, DESIGN 10.2). So every event starts here.
      beforeEvent: () => ensureFk(db),
      setAlarm: (at) => void ctx.storage.setAlarm(at),
    };
    ctx.blockConcurrencyWhile(async () => {
      this.core = new HubCore(host, this.config());
      this.core.init();
    });
  }

  /**
   * Call this FIRST in any method of yours (an RPC, an alarm handler) that may write before the library does. Durable Object SQLite starts with
   * foreign_keys ON, the library switches it off for migrations, and it can only be switched back on before an event's first write (DESIGN 10.2):
   * a write of yours that comes first would leave foreign keys off for the whole event ("foreign_keys could not be enabled in this event").
   */
  protected beginEvent(): void { this.core.host.beforeEvent?.(); }

  private wrap(ws: WebSocket): HubSocket {
    let w = this.wrappers.get(ws);
    if (!w) {
      let cache: Att | null | undefined;
      w = {
        send: (t) => ws.send(t),
        close: (code, reason) => ws.close(code, reason),
        get: () => (cache === undefined ? (cache = (ws.deserializeAttachment() as Att | null) ?? null) : cache),
        set: (a) => { cache = a; ws.serializeAttachment(a); },
      };
      this.wrappers.set(ws, w);
    }
    return w;
  }

  // ---- WebSocket (hibernation API) ---------------------------------------------------------------------------------------------
  async fetch(req: Request): Promise<Response> {
    if (req.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
    if (this.core.blocked) return new Response(`maintenance: ${this.core.blocked.message}`, { status: 503, headers: { "retry-after": "30" } });
    const principal = await this.authenticate(req);
    if (!principal) return new Response("unauthorized", { status: 401 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    this.core.open(this.wrap(pair[1]), principal);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) { this.core.onMessage(this.wrap(ws), raw); }
  async webSocketClose(ws: WebSocket, code: number) { this.core.onClose(this.wrap(ws)); try { ws.close(code === 1005 ? CLOSE.normal : code, "bye"); } catch { /* already closed */ } }
  async webSocketError(ws: WebSocket) { this.core.onClose(this.wrap(ws)); }
  async alarm() { await this.core.alarm(); }

  // ---- RPC for trusted Worker code (the stub is the access control: whoever holds the binding may call these) -------------------------
  ingest(req: Parameters<HubCore["ingest"]>[0]) { return this.core.ingest(req); }
  ingestRows(req: Parameters<HubCore["ingestRows"]>[0]) { return this.core.ingestRows(req); }
  importBatch(req: Parameters<HubCore["importBatch"]>[0]) { return this.core.importBatch(req); }
  importCursor(job: string) { return this.core.importCursor(job); }
  stats(tables: string[]) { return this.core.stats(tables); }
  exportRows(req: Parameters<HubCore["exportRows"]>[0]) { return this.core.exportRows(req); }
  info() { return this.core.info(); }
  query(sql: string, params: any[] = []): Row[] { return this.core.query(sql, params); }
  disconnectUser(userId: string) { return this.core.disconnectUser(userId); }
  compact() { return this.core.compact(); }
  housekeeping() { return this.core.housekeeping(); }
  migrateStep(opts?: { rows?: number }) { return this.core.migrateStep(opts); }
  pendingMigrationCost() { return this.core.pendingMigrationCost(); }
}

function ensureFk(db: Db) {
  const on = () => (db.all<{ foreign_keys: number }>(`PRAGMA foreign_keys`)[0] as any).foreign_keys === 1;
  if (on()) return;
  db.run(`PRAGMA foreign_keys = ON`);
  if (!on()) throw new Error("foreign_keys could not be enabled in this event");
}
