/**
 * PROTOTYPE 1: the draft pick with a clock and an autopick.
 *
 *   human pick   a plain INSERT into draft_pick; policy checks turn order, the `onWrite` hook runs the consequences
 *   clock        the hook stamps the deadline (the SERVER's clock) and writes a timer row; the alarm is armed for the earliest timer
 *   autopick     the alarm finds the due timer and makes the pick for the team on the clock, with the SAME consequences code
 *   pause/undo   hooks on the draft and draft_pick rows
 *
 * Both paths call `afterPickEffects`: a list of statements computed from the state before the pick (see effects.ts).
 */
import type { Row } from "../../src/core/db.ts";
import type { PolicyCtx } from "../../src/schema/index.ts";
import type { HubCore } from "../../src/server/core.ts";
import { allMembers, apply, clearTimer, commit, logTx, managersOf, notify, one, setTimer, settingsOf, stmt, type Reader, type Stmt } from "./effects.ts";
import { autopick, BENCH, nextDailyRun, teamOnClock } from "./logic.ts";

const orderOf = (d: Row) => JSON.parse(d.order as string) as string[];

/** when the clock for the pick now on the clock should fire: its deadline, or at once for a team on autodraft */
function clockTimer(db: Reader, d: Row, deadline: number, now: number): Stmt {
  const team = teamOnClock(orderOf(d), d.current_pick as number);
  const auto = one<{ autodraft: number }>(db, `SELECT autodraft FROM fantasy_team WHERE id = ?`, team)?.autodraft === 1;
  return setTimer(`draft:${d.id}`, "draft", auto ? now : deadline);
}

/** Everything that follows a pick (the pick row itself is already written, or is the statement before these). */
export function afterPickEffects(db: Reader, pick: Row, now: number): Stmt[] {
  const d = one(db, `SELECT * FROM draft WHERE id = ?`, pick.draft_id as string)!;
  const order = orderOf(d), total = (d.rounds as number) * order.length;
  const lg = pick.league_id as string, s = settingsOf(db, lg);
  // a drafted player starts on the bench; the manager sets the lineup (lineup.auto) after the draft, as in Benchwarmer
  const out: Stmt[] = [
    stmt(`INSERT INTO roster_entry(id, league_id, team_id, player_id, slot, acquired_via, acquired_at) VALUES (?, ?, ?, ?, ?, 'draft', ?)`, `${lg}:${pick.player_id}`, lg, pick.team_id as string, pick.player_id as string, BENCH, now),
    stmt(`UPDATE draft_pick SET picked_at = ? WHERE id = ?`, now, pick.id as string), // the server's clock, not the client's
  ];
  if ((pick.overall as number) >= total) {
    out.push(
      stmt(`UPDATE draft SET status = 'complete', completed_at = ?, pick_deadline_at = NULL WHERE id = ?`, now, d.id as string), clearTimer(`draft:${d.id}`),
      stmt(`UPDATE league SET status = 'inseason', updated_at = ? WHERE id = ?`, now, lg),
      logTx(lg, `${lg}:draft_complete`, "draft_complete", null, null, null, null, now),
      setTimer(`waivers:${lg}`, "waivers", nextDailyRun(s.waiver.processHour, now)),
      ...notify(lg, allMembers(db, lg), `draft-done:${lg}`, "draft", "The draft is over", "Rosters are set. Free agency is open.", `/league/${lg}`, now),
    );
    return out;
  }
  const next = (pick.overall as number) + 1, deadline = now + (d.pick_seconds as number) * 1000;
  const nextTeam = teamOnClock(order, next);
  out.push(
    stmt(`UPDATE draft SET current_pick = ?, pick_deadline_at = ? WHERE id = ?`, next, deadline, d.id as string),
    clockTimer(db, { ...d, current_pick: next }, deadline, now),
    ...notify(lg, managersOf(db, lg, [nextTeam]), `clock:${d.id}:${next}`, "draft", "You are on the clock", `Pick ${next}`, `/league/${lg}/draft`, now),
  );
  return out;
}

/** The pick the clock makes for the team on the clock, or null when nothing is due (a stale timer). */
export function autopickEffects(db: Reader, draftId: string, now: number): { overall: number; key: string; stmts: Stmt[] } | null {
  const d = one(db, `SELECT * FROM draft WHERE id = ?`, draftId);
  if (!d || d.status !== "live") return null;
  const order = orderOf(d), overall = d.current_pick as number, team = teamOnClock(order, overall);
  const auto = one<{ autodraft: number }>(db, `SELECT autodraft FROM fantasy_team WHERE id = ?`, team)?.autodraft === 1;
  if (!auto && (d.pick_deadline_at === null || now < (d.pick_deadline_at as number))) return null;
  const lg = d.league_id as string, s = settingsOf(db, lg);
  const queue = db.all<{ player_id: string }>(`SELECT player_id FROM draft_queue WHERE team_id = ? ORDER BY rank`, [team]).map((q) => q.player_id);
  const available = db.all<{ id: string; adp: number | null; position: string }>(`SELECT id, adp, position FROM player WHERE active = 1 AND id NOT IN (SELECT player_id FROM draft_pick WHERE draft_id = ?)`, [draftId]);
  const mine = db.all<{ position: string }>(`SELECT p.position FROM draft_pick k JOIN player p ON p.id = k.player_id WHERE k.draft_id = ? AND k.team_id = ?`, [draftId, team]);
  const playerId = autopick({ queue, available, roster: mine, s });
  if (!playerId) return null;
  const pick: Row = { id: `${draftId}:${overall}`, draft_id: draftId, league_id: lg, overall, round: Math.ceil(overall / order.length), team_id: team, player_id: playerId, card_kind: null, picked_by: null, auto: 1, picked_at: now };
  const cols = Object.keys(pick);
  // the key says WHICH clock this pick answers: the same pick number comes round again after an undo, with a new deadline
  return { overall, key: `autopick:${draftId}:${overall}:${d.pick_deadline_at}`, stmts: [stmt(`INSERT INTO draft_pick(${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, ...cols.map((c) => pick[c])), ...afterPickEffects(db, pick, now)] };
}

/** Alarm: make every pick whose clock has run out (and the autodraft teams' picks that follow at once). */
export function runDraftTimers(core: HubCore, now: number) {
  let last = "";
  for (let guard = 0; guard < 5000; guard++) {
    const due = one<{ id: string }>(core.db, `SELECT id FROM timer WHERE kind = 'draft' AND due_at <= ? ORDER BY due_at LIMIT 1`, now);
    if (!due) return;
    const draftId = due.id.slice("draft:".length);
    const e = autopickEffects(core.db, draftId, now);
    if (!e) { commit(core, `draft-stale:${due.id}:${now}`, [clearTimer(due.id)]); continue; }
    if (e.key === last) return; // the commit was a duplicate of the one before: nothing moved, do not spin
    last = e.key;
    commit(core, e.key, e.stmts);
  }
}

// ---- the hooks ---------------------------------------------------------------------------------------------------------------------------------
/** onWrite of `draft` (the commissioner changed it): the server stamps the clock, whatever the client wrote for it. */
export function draftHook(c: PolicyCtx) {
  if (c.op !== "u") return;
  const b = c.before!, a = c.after!, now = c.now, lg = a.league_id as string, out: Stmt[] = [];
  if (b.status !== a.status) {
    if (b.status === "scheduled" && a.status === "live") {
      const deadline = now + (a.pick_seconds as number) * 1000;
      out.push(stmt(`UPDATE draft SET started_at = ?, pick_deadline_at = ?, current_pick = 1, paused_remaining_ms = NULL WHERE id = ?`, now, deadline, a.id as string), stmt(`UPDATE league SET status = 'drafting', updated_at = ? WHERE id = ?`, now, lg),
        clockTimer(c.db, { ...a, current_pick: 1 }, deadline, now), ...notify(lg, allMembers(c.db, lg), `draft-start:${lg}`, "draft", "The draft has started", "", `/league/${lg}/draft`, now));
    } else if (b.status === "live" && a.status === "paused") {
      out.push(stmt(`UPDATE draft SET paused_remaining_ms = ?, pick_deadline_at = NULL WHERE id = ?`, Math.max(0, ((b.pick_deadline_at as number | null) ?? now) - now), a.id as string), clearTimer(`draft:${a.id}`));
    } else if (b.status === "paused" && a.status === "live") {
      const deadline = now + ((b.paused_remaining_ms as number | null) ?? (a.pick_seconds as number) * 1000);
      out.push(stmt(`UPDATE draft SET pick_deadline_at = ?, paused_remaining_ms = NULL WHERE id = ?`, deadline, a.id as string), clockTimer(c.db, a, deadline, now));
    }
  }
  if (b.lottery_at === null && a.lottery_at !== null) {
    // the shuffle is the server's: whatever order the client wrote is replaced, and the time is the server's too
    const order = orderOf(a);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    out.push(stmt(`UPDATE draft SET "order" = ?, lottery_at = ? WHERE id = ?`, JSON.stringify(order), now, a.id as string),
      ...notify(lg, allMembers(c.db, lg), `lottery:${lg}`, "draft", "The draft lottery is done", "", `/league/${lg}/draft`, now));
  }
  apply(c.db, out);
}

/** onWrite of `draft_pick`: a pick made (afterPickEffects) or undone by the commissioner. */
export function pickHook(c: PolicyCtx) {
  if (c.op === "i") return apply(c.db, afterPickEffects(c.db, c.after!, c.now));
  if (c.op !== "d") return;
  const p = c.before!, d = one(c.db, `SELECT * FROM draft WHERE id = ?`, p.draft_id as string)!;
  const live = d.status === "live", deadline = c.now + (d.pick_seconds as number) * 1000;
  apply(c.db, [
    stmt(`DELETE FROM roster_entry WHERE league_id = ? AND player_id = ? AND acquired_via = 'draft'`, p.league_id as string, p.player_id as string),
    stmt(`UPDATE draft SET current_pick = ?, pick_deadline_at = ?, paused_remaining_ms = ? WHERE id = ?`, p.overall as number, live ? deadline : null, live ? null : (d.pick_seconds as number) * 1000, d.id as string),
    live ? clockTimer(c.db, { ...d, current_pick: p.overall }, deadline, c.now) : clearTimer(`draft:${d.id}`),
  ]);
}

/** policy of `draft` updates: the commissioner, a legal transition, no changes to the shape of a draft that has started. */
export function draftPolicy(c: PolicyCtx, isCommish: boolean, changed: string[]): true | string {
  if (c.op !== "u") return "drafts are created by the server";
  if (!isCommish) return "only the commissioner can run the draft";
  const b = c.before!, a = c.after!;
  const open = ["status", "scheduled_at", "order", "order_method", "lottery_at", "rounds", "pick_seconds"];
  const bad = changed.find((k) => !open.includes(k));
  if (bad) return `${bad} is kept by the server`;
  if (changed.includes("status")) {
    const legal: Record<string, string[]> = { scheduled: ["live"], live: ["paused"], paused: ["live"] };
    if (!legal[b.status as string]?.includes(a.status as string)) return `a draft cannot go from ${b.status} to ${a.status}`;
  }
  if (b.status !== "scheduled" && changed.some((k) => ["order", "order_method", "lottery_at", "rounds", "pick_seconds"].includes(k))) return "the draft has already started";
  if (changed.includes("order")) {
    const teams = c.db.all<{ id: string }>(`SELECT id FROM fantasy_team WHERE league_id = ?`, [a.league_id as string]).map((t) => t.id).sort();
    if (JSON.stringify([...orderOf(a)].sort()) !== JSON.stringify(teams)) return "the draft order must list every team once";
  }
  if (changed.includes("lottery_at") && (a.order_method !== "random" || b.lottery_at !== null)) return "the lottery runs once, for a random draft order";
  return true;
}

