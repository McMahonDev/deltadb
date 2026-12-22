/**
 * The ingest worker's way into the hub: a batch of message rows (what the IMAP sync produced), upserted in ONE commit together with the
 * folder counters they change (`HubCore.ingest({ key, run })`: trusted code in the commit). Idempotent by key: a retried batch is a no-op.
 * Rows sync out to every device whose window covers them like any other change.
 */
import type { Db, Row } from "../../src/core/db.ts";
import type { HubCore } from "../../src/server/core.ts";

const COLS = ["id", "account_id", "mailbox_id", "role", "uid", "message_id", "thread_id", "subject", "sender", "from_addr", "to_text", "date", "snippet", "unread", "flagged", "answered", "draft", "labels", "size", "has_attachments", "body_key", "snoozed_until"];
const UPSERT = `INSERT INTO message (${COLS.map((c) => `"${c}"`).join(",")}) VALUES (${COLS.map(() => "?").join(",")}) ON CONFLICT(id) DO UPDATE SET ${COLS.slice(1).map((c) => `"${c}" = excluded."${c}"`).join(",")}`;
const num = (v: unknown) => (v === true ? 1 : v === false || v == null ? 0 : Number(v));

export function applyMessages(db: Db, rows: Row[]) {
  const delta = new Map<string, { unread: number; total: number }>();
  const add = (box: string, unread: number, total: number) => { const d = delta.get(box) ?? { unread: 0, total: 0 }; d.unread += unread; d.total += total; delta.set(box, d); };
  for (const r of rows) {
    const prev = db.all<{ mailbox_id: string; unread: number }>(`SELECT mailbox_id, unread FROM message WHERE id = ?`, [r.id as string])[0];
    if (prev) add(prev.mailbox_id, -num(prev.unread), -1);
    add(r.mailbox_id as string, num(r.unread), 1);
    db.run(UPSERT, COLS.map((c) => { const v = r[c]; return typeof v === "boolean" ? Number(v) : v === undefined ? null : v; }) as any[]);
  }
  for (const [box, d] of delta) if (d.unread || d.total) db.run(`UPDATE mailbox SET unread_count = unread_count + ?, total_count = total_count + ? WHERE id = ?`, [d.unread, d.total, box]);
}

/** Upsert messages and keep the counters of their folders in step, in one commit. */
export function ingestMessages(core: HubCore, key: string, rows: Row[]) {
  return core.ingest({ key, run: (db) => applyMessages(db, rows) });
}
export function ingestRowsOf(core: HubCore, key: string, t: "account" | "mailbox" | "draft", rows: Row[]) {
  return core.ingestRows({ key, rows: rows.map((row) => ({ t, row })) });
}
