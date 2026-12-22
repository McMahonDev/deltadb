/**
 * The mail proving ground: the shape of `~/websites/mail`'s data model (apps/api/src/mail/model.ts, read-only reference) as deltadb
 * sees it, to drive WINDOWS (DESIGN 23). A scope is ONE user's mailbox (one Durable Object: every account, folder and message of one
 * person). The model's rules of thumb, each one a decision this file makes:
 *   - The message ROW is metadata plus a snippet. The body is not in the row: `body_key` names the object in R2 that the app fetches on
 *     demand and caches. A row without its body is a complete row to the engine (nothing is "partial").
 *   - Every list of the app is a WINDOW over `message` ordered by `date`: one folder (mailbox_id), the unified inbox (role = 'inbox'
 *     across accounts: `role` is denormalized from the folder for it), the unread list, a thread (all of its messages, no window).
 *     The indexes below are the ones those windows need (the hub refuses a window nothing indexes, `no_index`).
 *   - Joins are not synced (decision 1): the sender's name and address live in the row, labels are a JSON array in a text column,
 *     the folder's counters (`unread_count`, `total_count`) are denormalized columns the server keeps: a device holding a window of a
 *     folder cannot count the folder.
 *   - Flags and folder moves are CLIENT writes (offline-first, last writer wins per column); the hub queues the write-back to the
 *     mail server in `outbox` (server only: it has no read rule, so no client can subscribe to it) in the same commit.
 *   - `from` is an SQL keyword: the display name column is `sender`.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

const bool = (name: string) => integer(name, { mode: "boolean" });
const ts = (name: string) => integer(name, { mode: "timestamp_ms" });
const oneOf = (col: { name: string }, vals: string[]) => sql.raw(`"${col.name}" IN (${vals.map((v) => `'${v}'`).join(", ")})`);

export const ROLES = ["inbox", "sent", "drafts", "trash", "spam", "archive", "other"] as const;
export const DRAFT_STATES = ["draft", "scheduled", "sending", "failed"] as const;
export const OUTBOX_KINDS = ["flags", "move", "delete", "send"] as const;

export const account = sqliteTable("account", {
  id: text("id").primaryKey(),
  address: text("address").notNull(),
  name: text("name").notNull(),
  provider: text("provider").notNull().default("imap"),
  /** how many days of mail a device holds by default (the app's default window; each device may keep more) */
  window_days: integer("window_days").notNull().default(30),
  created_at: ts("created_at").notNull(),
});

export const mailbox = sqliteTable("mailbox", {
  id: text("id").primaryKey(),
  account_id: text("account_id").notNull(),
  name: text("name").notNull(),
  role: text("role").notNull().default("other"),
  /** denormalized counters, kept by the server in the commit that changes a message: a device with a window cannot count the folder */
  unread_count: integer("unread_count").notNull().default(0),
  total_count: integer("total_count").notNull().default(0),
}, (t) => [check("mailbox_role", oneOf(t.role, [...ROLES])), index("mailbox_account").on(t.account_id)]);

export const message = sqliteTable("message", {
  /** `${account}:${mailbox}:${uid}` */
  id: text("id").primaryKey(),
  account_id: text("account_id").notNull(),
  mailbox_id: text("mailbox_id").notNull(),
  /** the folder's role, denormalized so the unified inbox is one indexed range */
  role: text("role").notNull(),
  uid: integer("uid").notNull(),
  message_id: text("message_id").notNull().default(""),
  thread_id: text("thread_id").notNull(),
  subject: text("subject").notNull().default(""),
  sender: text("sender").notNull().default(""),
  from_addr: text("from_addr").notNull().default(""),
  to_text: text("to_text").notNull().default(""),
  /** the sort key of every list (ms) */
  date: integer("date").notNull(),
  snippet: text("snippet").notNull().default(""),
  unread: bool("unread").notNull().default(true),
  flagged: bool("flagged").notNull().default(false),
  answered: bool("answered").notNull().default(false),
  draft: bool("draft").notNull().default(false),
  labels: text("labels").notNull().default("[]"),
  size: integer("size").notNull().default(0),
  has_attachments: bool("has_attachments").notNull().default(false),
  /** the object in R2 holding the body (and attachments' metadata); null until the ingest worker stored it */
  body_key: text("body_key"),
  snoozed_until: integer("snoozed_until"),
}, (t) => [
  // every window index is (equality columns..., order column, primary key): the hub serves a window, its count and its refill from it
  index("message_box_date").on(t.mailbox_id, t.date, t.id),
  index("message_role_date").on(t.role, t.date, t.id),
  index("message_role_unread").on(t.role, t.unread, t.date, t.id),
  index("message_account_date").on(t.account_id, t.date, t.id),
  index("message_flagged_date").on(t.flagged, t.date, t.id),
  index("message_thread").on(t.thread_id, t.date, t.id),
  check("message_role", oneOf(t.role, [...ROLES])),
]);

/** Drafts and scheduled sends: written by clients (any device), last writer wins per column. */
export const draft = sqliteTable("draft", {
  id: text("id").primaryKey(),
  account_id: text("account_id").notNull(),
  in_reply_to: text("in_reply_to"),
  to_text: text("to_text").notNull().default(""),
  cc_text: text("cc_text").notNull().default(""),
  subject: text("subject").notNull().default(""),
  body: text("body").notNull().default(""),
  state: text("state").notNull().default("draft"),
  send_at: integer("send_at"),
  updated_at: integer("updated_at").notNull(),
}, (t) => [check("draft_state", oneOf(t.state, [...DRAFT_STATES])), index("draft_account").on(t.account_id, t.updated_at, t.id)]);

/** SERVER ONLY (no read rule): the write-back queue to the mail server, filled in the same commit as the client write that caused it. */
export const outbox = sqliteTable("outbox", {
  /** `${batchId}:${opIndex}`: a retried client batch cannot queue the same write-back twice */
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  message_id: text("message_id").notNull(),
  payload: text("payload").notNull().default("{}"),
  state: text("state").notNull().default("queued"),
  created_at: integer("created_at").notNull(),
}, (t) => [check("outbox_kind", oneOf(t.kind, [...OUTBOX_KINDS])), index("outbox_state").on(t.state, t.created_at)]);

export const mailTables = { account, mailbox, message, draft, outbox };
