/**
 * Server-side rules of the mail scope (hub only). The scope is one person's mailbox: whoever the Worker in front verified as the owner
 * may read everything in it, so `read` is `true` everywhere. What needs a rule is the writing:
 *   - messages arrive from the mail server (ingest), never from a client: no inserts. A client may flag, label, snooze, move to another folder
 *     of the same account, and delete from the trash.
 *   - a move must leave `role` (the folder's role, denormalized for the unified inbox) consistent with the folder: the client sends both.
 *   - every accepted change queues its write-back to the mail server in `outbox` (a table no client can read), in the same commit, with an
 *     id made of the client's batch id and the op's position (a retry of the batch cannot queue it twice); and keeps the folder counters.
 */
import { defineRules, Reject, type PolicyCtx } from "../../src/schema/index.ts";
import { mailSchema } from "./index.ts";

const FLAG_COLUMNS = ["unread", "flagged", "answered", "labels", "snoozed_until"];

function messagePolicy(c: PolicyCtx): true | string {
  if (c.op === "i") return "messages arrive from the mail server";
  const before = c.before!;
  if (c.op === "d") return before.role === "trash" ? true : "only a message in the trash can be deleted";
  const after = c.after!;
  if (after.mailbox_id === before.mailbox_id && after.role === before.role) return true;
  const box = c.db.all<{ account_id: string; role: string }>(`SELECT account_id, role FROM mailbox WHERE id = ?`, [after.mailbox_id as string])[0];
  if (!box) return "that folder does not exist";
  if (box.account_id !== before.account_id) return "a message cannot move to another account";
  if (box.role !== after.role) return `the folder's role is ${box.role}, not ${String(after.role)}`;
  return true;
}

/** the counters of a folder follow its messages, in the commit that changes them */
function counters(c: PolicyCtx) {
  const bump = (mailbox: string, unread: number, total: number) => {
    if (unread || total) c.db.run(`UPDATE mailbox SET unread_count = unread_count + ?, total_count = total_count + ? WHERE id = ?`, [unread, total, mailbox]);
  };
  const u = (r: Record<string, unknown> | null) => (r && r.unread ? 1 : 0);
  if (c.op === "d") bump(c.before!.mailbox_id as string, -u(c.before), -1);
  else if (c.before && c.after) {
    if (c.before.mailbox_id === c.after.mailbox_id) bump(c.after.mailbox_id as string, u(c.after) - u(c.before), 0);
    else { bump(c.before.mailbox_id as string, -u(c.before), -1); bump(c.after.mailbox_id as string, u(c.after), 1); }
  }
}

function messageWriteBack(c: PolicyCtx) {
  counters(c);
  const id = `${c.batchId}:${c.opIndex}`;
  const queue = (kind: string, payload: unknown) => c.db.run(`INSERT OR IGNORE INTO outbox(id, kind, message_id, payload, created_at) VALUES (?, ?, ?, ?, ?)`, [id + ":" + kind, kind, (c.before ?? c.after)!.id as string, JSON.stringify(payload), c.now]);
  if (c.op === "d") return queue("delete", {});
  if (!c.before || !c.after) return;
  const flags = Object.fromEntries(FLAG_COLUMNS.filter((k) => c.before![k] !== c.after![k]).map((k) => [k, c.after![k]]));
  if (Object.keys(flags).length) queue("flags", flags);
  if (c.before.mailbox_id !== c.after.mailbox_id) queue("move", { from: c.before.mailbox_id, to: c.after.mailbox_id });
}

export const mailRules = defineRules(mailSchema, {
  account: { read: true },
  mailbox: { read: true },
  message: { read: true, clientWrites: true, conflict: "lww", writable: [...FLAG_COLUMNS, "mailbox_id", "role"], policy: messagePolicy, onWrite: messageWriteBack },
  draft: { read: true, clientWrites: true, conflict: "lww" },
  // outbox: no read rule = server only
});
export { Reject };
