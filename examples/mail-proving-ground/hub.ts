/**
 * The mail scope on Cloudflare: one Durable Object per user. The Worker in front verified the session and passes the user id in a
 * header only it can set (it is the only caller that can reach this object). LOCAL-ONLY example: nothing here is deployed.
 */
import { DeltaHub, type HubConfig, type Principal } from "../../src/server/hub.ts";
import type { Row } from "../../src/core/db.ts";
import { mailConfig, ownerOf } from "./config.ts";
import { ingestMessages, ingestRowsOf } from "./ingest.ts";
import { ftsQuery } from "./search.ts";

interface Env { MAIL: DurableObjectNamespace<MailHub> }
const verified = (req: Request) => req.headers.get("x-verified-user") ?? new URL(req.url).searchParams.get("user");

export class MailHub extends DeltaHub<Env> {
  config(): HubConfig { return mailConfig(); }
  authenticate(req: Request): Principal | null { const uid = verified(req); return uid ? ownerOf(uid) : null; }

  // what the ingest Worker (IMAP sync) calls: rows in, counters in step, one commit, idempotent by key
  ingestMessages(key: string, rows: Row[]) { return ingestMessages(this.core, key, rows); }
  ingestRows(req: { key?: string; rows: Array<{ t: string; row: Row }> }) { return super.ingestRows(req); }
  ingestAccounts(key: string, t: "account" | "mailbox" | "draft", rows: Row[]) { return ingestRowsOf(this.core, key, t, rows); }

  /** "Search the server too": full-text search over EVERY message (the hub's index covers them all); returns ids, newest first. The device holds them with a `messagesById` slice. */
  search(typed: string, limit = 50): Array<{ id: string; date: number; subject: string }> {
    const q = ftsQuery(typed);
    if (q === null) return [];
    return this.core.query(
      `SELECT m.id, m.date, m.subject FROM message_fts f JOIN message m ON m.rowid = f.rowid WHERE message_fts MATCH ? ORDER BY m.date DESC, m.id DESC LIMIT ${Math.min(Math.max(1, limit), 200)}`, [q]) as any;
  }
}

export default {
  async fetch(req: Request, env: Env) {
    const m = /^\/mail\/([^/]+)\/ws$/.exec(new URL(req.url).pathname);
    if (!m) return new Response("mail proving ground example");
    return env.MAIL.getByName(m[1]).fetch(req);
  },
};
