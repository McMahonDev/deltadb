/**
 * The slices a mail client holds, as the app declares them. Every list is a window: the newest `limit` messages of an index range,
 * kept live. A thread is not a window (all of its messages, however old). Declaring a shape costs nothing until a scope is used.
 */
import { and, eq, shape } from "../../src/schema/index.ts";

export const WINDOW_DEFAULT = 100;

export const accounts = () => shape("account").named("accounts").toSub();
export const mailboxes = () => shape("mailbox").named("mailboxes").toSub();
export const drafts = () => shape("draft").named("drafts").toSub();

/** one folder, newest first */
export const folder = (mailboxId: string, limit = WINDOW_DEFAULT, whole = false, page?: number) =>
  shape("message").where(eq("mailbox_id", mailboxId)).window({ order: "date", dir: "desc", limit, whole, page }).named(`folder:${mailboxId}`).toSub();
/** the unified inbox: every account's inbox as one list */
export const unifiedInbox = (limit = WINDOW_DEFAULT, whole = false) =>
  shape("message").where(eq("role", "inbox")).window({ order: "date", dir: "desc", limit, whole }).named("inbox:all").toSub();
export const unreadInbox = (limit = WINDOW_DEFAULT) =>
  shape("message").where(and(eq("role", "inbox"), eq("unread", true))).window({ order: "date", dir: "desc", limit }).named("inbox:unread").toSub();
export const flagged = (limit = WINDOW_DEFAULT) =>
  shape("message").where(eq("flagged", true)).window({ order: "date", dir: "desc", limit }).named("flagged").toSub();
/** every message of one account, newest first: the "keep the whole mailbox of this account on this device" opt-in is `accountAll(id, 500, true, 1000)` (`page`: rows per request while it pages outward) */
export const accountAll = (accountId: string, limit = WINDOW_DEFAULT, whole = false, page?: number) =>
  shape("message").where(eq("account_id", accountId)).window({ order: "date", dir: "desc", limit, whole, page }).named(`account:${accountId}`).toSub();
/** a conversation: every message of the thread, newest last in the UI */
export const thread = (threadId: string) => shape("message").where(eq("thread_id", threadId)).named(`thread:${threadId}`).toSub();
/** a few specific messages (the results of a search the server answered) */
export const messagesById = (name: string, ids: string[]) => shape("message").where({ f: "id", op: "in", v: ids }).named(`found:${name}`).toSub();

/** the base subs of every mail screen: accounts, folders, drafts (small), plus the windows the app wants */
export const baseSubs = () => [accounts(), mailboxes(), drafts()];
