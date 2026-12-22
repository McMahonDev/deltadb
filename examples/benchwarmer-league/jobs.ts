/**
 * The league hub's server jobs: what `HubConfig.onAlarm` runs, and how the alarm gets armed.
 *
 *   timers      rows (`timer`) written by hooks and by earlier jobs; the alarm is armed for the earliest
 *   outbox      effects on other scopes (a notification belongs to a person's own scope) written with their cause; the alarm hands them to `deliver`
 *   arming      `armAlarm(core)` after every event that may have written a timer or an outbox row (the Durable Object class calls it after each
 *               socket message and each RPC: see hub.ts). There is no library hook for "after a commit" yet: DESIGN 22.
 *
 * A Durable Object has ONE alarm, and the library arms it for housekeeping every 7 days: `armAlarm` never sets it later than that.
 */
import type { Row } from "../../src/core/db.ts";
import type { HubCore } from "../../src/server/core.ts";
import { runDraftTimers } from "./draft-clock.ts";
import { commit, nextDue, outboxPending, stmt } from "./effects.ts";
import { runTradeTimers } from "./trade-exec.ts";
import { runWaiverTimers } from "./waiver-run.ts";

export interface OutboxRow { id: string; league_id: string; kind: string; user_ids: string[]; title: string; body: string; url: string | null; created_at: number }
/** hand notifications to the scopes they belong to (RPC to each user's Durable Object); may throw: the rows stay and are retried */
export type Deliver = (rows: OutboxRow[]) => void | Promise<void>;
const WEEK = 7 * 24 * 3600 * 1000, RETRY = 30_000;

/** Run everything that is due, deliver the outbox, arm the next alarm. */
export function leagueAlarm(deliver?: Deliver) {
  return async (core: HubCore) => {
    const now = core.host.now();
    runDraftTimers(core, now);
    runTradeTimers(core, now);
    runWaiverTimers(core, now);
    let failed = false;
    if (deliver) failed = !(await deliverOutbox(core, deliver, now));
    armAlarm(core, failed ? now + RETRY : undefined);
  };
}

async function deliverOutbox(core: HubCore, deliver: Deliver, now: number): Promise<boolean> {
  const rows = core.db.all<Row>(`SELECT * FROM outbox WHERE delivered_at IS NULL ORDER BY created_at, id LIMIT 200`).map((r) => ({ ...r, user_ids: JSON.parse(r.user_ids as string) }) as OutboxRow);
  if (!rows.length) return true;
  try { await deliver(rows); } catch { return false; }
  commit(core, `outbox:${rows[0].id}:${rows.length}`, [stmt(`UPDATE outbox SET delivered_at = ? WHERE id IN (${rows.map(() => "?").join(",")})`, now, ...rows.map((r) => r.id))]);
  return true;
}

/**
 * Ask the library for the alarm at the earliest of: the next timer, a pending delivery (soon). The library keeps the weekly housekeeping
 * next to it (`HubCore.schedule`), so this never overwrites it. Called by `HubConfig.afterCommit` after every commit, and by the alarm itself.
 */
export function armAlarm(core: HubCore, retryAt?: number) {
  const now = core.host.now();
  let at: number | null = nextDue(core.db);
  if (outboxPending(core.db) > 0) at = Math.min(at ?? Infinity, retryAt ?? now + 500);
  core.schedule(at);
}

