/**
 * PROTOTYPE 2: accepting a trade.
 *
 *   propose      plain INSERTs of the trade and its items; the hook stamps the expiry and starts its timer
 *   accept       the receiving team UPDATEs status proposed -> review; the hook validates against the rosters AS THEY ARE NOW (a stale trade is
 *                refused with a reason), then either completes it at once (no review period) or opens the review and starts its timer
 *   vote         trade_vote rows; the hook vetoes the trade when enough teams said so
 *   approve/veto/reverse   the commissioner UPDATEs status; the hook runs the matching consequence
 *   expire/finish   the alarm: offers that ran out, reviews that ended
 *
 * `executeEffects` is the whole trade as a list of statements: roster moves, drops to waivers, pick ownership, the other trades the moved
 * players were in (failed), the activity log and the notifications.
 */
import type { Row } from "../../src/core/db.ts";
import { Reject, type PolicyCtx } from "../../src/schema/index.ts";
import type { HubCore } from "../../src/server/core.ts";
import { allMembers, apply, clearTimer, commit, logTx, managersOf, notify, one, putOnWaivers, rosterOf, setTimer, settingsOf, stmt, type Reader, type Stmt } from "./effects.ts";
import { BENCH, dropWaiverUntil, rosterLimit } from "./logic.ts";

const HOUR = 3_600_000;
const list = (v: unknown): string[] => (typeof v === "string" ? JSON.parse(v) : (v as string[] | null)) ?? [];
const nameOf = (db: Reader, playerId: string) => one<{ name: string }>(db, `SELECT name FROM player WHERE id = ?`, playerId)?.name ?? "a player";

/** null when the trade can still happen, else why not (the rosters may have moved since it was proposed) */
export function tradeProblem(db: Reader, t: Row): string | null {
  const lg = t.league_id as string, items = db.all<Row>(`SELECT * FROM trade_item WHERE trade_id = ?`, [t.id as string]);
  if (!items.length) return "a trade needs something in it";
  const delta = new Map<string, number>(), drops = { [t.proposer_team_id as string]: list(t.proposer_drops), [t.receiver_team_id as string]: list(t.receiver_drops) };
  const bump = (team: string, n: number) => delta.set(team, (delta.get(team) ?? 0) + n);
  for (const i of items) {
    if (i.player_id) {
      const e = one<{ team_id: string }>(db, `SELECT team_id FROM roster_entry WHERE league_id = ? AND player_id = ?`, lg, i.player_id as string);
      if (!e || e.team_id !== i.from_team_id) return `${nameOf(db, i.player_id as string)} is no longer on that roster`;
      bump(i.from_team_id as string, -1); bump(i.to_team_id as string, 1);
    } else if (i.pick_season !== null) {
      const owner = one<{ owner_team_id: string }>(db, `SELECT owner_team_id FROM pick_owner WHERE league_id = ? AND season = ? AND round = ? AND original_team_id = ?`, lg, i.pick_season as number, i.pick_round as number, i.pick_original_team_id as string)?.owner_team_id ?? i.pick_original_team_id;
      if (owner !== i.from_team_id) return "a pick in this trade has changed hands";
    }
  }
  for (const [team, ids] of Object.entries(drops)) for (const p of ids) {
    const e = one<{ team_id: string }>(db, `SELECT team_id FROM roster_entry WHERE league_id = ? AND player_id = ?`, lg, p);
    if (!e || e.team_id !== team) return `${nameOf(db, p)} is no longer there to drop`;
    bump(team, -1);
  }
  const limit = rosterLimit(settingsOf(db, lg));
  for (const [team, d] of delta) {
    const have = one<{ n: number }>(db, `SELECT count(*) n FROM roster_entry WHERE team_id = ?`, team)!.n;
    if (have + d > limit) return `${one<{ name: string }>(db, `SELECT name FROM fantasy_team WHERE id = ?`, team)?.name ?? "a team"} would have too many players`;
  }
  return null;
}

/** The trade, done: everything it changes, as statements computed from the state before it. */
export function executeEffects(db: Reader, t: Row, now: number, by: string | null): Stmt[] {
  const lg = t.league_id as string, tid = t.id as string, s = settingsOf(db, lg);
  const items = db.all<Row>(`SELECT * FROM trade_item WHERE trade_id = ?`, [tid]);
  const out: Stmt[] = [];
  const until = dropWaiverUntil(s.waiver, now);
  const dropped: string[] = [];
  for (const [team, ids] of [[t.proposer_team_id as string, list(t.proposer_drops)], [t.receiver_team_id as string, list(t.receiver_drops)]] as const) {
    for (const p of ids) { dropped.push(p); out.push(stmt(`DELETE FROM roster_entry WHERE league_id = ? AND player_id = ?`, lg, p), ...putOnWaivers(s, lg, p, until), logTx(lg, `trade:${tid}:drop:${p}`, "drop", team, null, p, by, now)); }
  }
  const moved: string[] = [], lineage = one<{ lineage_id: string }>(db, `SELECT lineage_id FROM league WHERE id = ?`, lg)!.lineage_id;
  const picks: Row[] = [];
  for (const i of items) {
    if (i.player_id) { moved.push(i.player_id as string); out.push(stmt(`UPDATE roster_entry SET team_id = ?, slot = ?, acquired_via = 'trade', acquired_at = ? WHERE league_id = ? AND player_id = ?`, i.to_team_id as string, BENCH, now, lg, i.player_id as string)); }
    else if (i.pick_season !== null) { picks.push(i); out.push(stmt(`INSERT INTO pick_owner(id, league_id, season, round, original_team_id, owner_team_id) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET owner_team_id = excluded.owner_team_id`, `${lineage}:${i.pick_season}:${i.pick_round}:${i.pick_original_team_id}`, lg, i.pick_season as number, i.pick_round as number, i.pick_original_team_id as string, i.to_team_id as string)); }
  }
  // every other open trade that wanted one of these players or picks can no longer happen
  const gone = [...moved, ...dropped];
  const others = db.all<{ id: string }>(`SELECT DISTINCT t2.id FROM trade t2 JOIN trade_item i ON i.trade_id = t2.id WHERE t2.league_id = ? AND t2.id <> ? AND t2.status IN ('proposed', 'review') AND (${gone.length ? `i.player_id IN (${gone.map(() => "?").join(",")})` : "0"}${picks.map(() => " OR (i.pick_season = ? AND i.pick_round = ? AND i.pick_original_team_id = ?)").join("")})`,
    [lg, tid, ...gone, ...picks.flatMap((p) => [p.pick_season as number, p.pick_round as number, p.pick_original_team_id as string])]);
  for (const o of others) out.push(stmt(`UPDATE trade SET status = 'failed', reason = ? WHERE id = ?`, "A player or pick in this trade went into another trade.", o.id), clearTimer(`trade:${o.id}`));
  const teams = [t.proposer_team_id as string, t.receiver_team_id as string];
  out.push(stmt(`UPDATE trade SET status = 'completed', completed_at = ?, reason = NULL WHERE id = ?`, now, tid), clearTimer(`trade:${tid}`),
    ...teams.map((team) => logTx(lg, `trade:${tid}:${team}`, "trade", team, null, null, by, now)),
    ...notify(lg, managersOf(db, lg, teams), `trade-done:${tid}`, "trade", "Trade completed", "", `/league/${lg}/trades/${tid}`, now));
  return out;
}

/** A completed trade undone by the commissioner: players and picks go back where they still are; drops stay dropped. */
export function reverseEffects(db: Reader, t: Row, now: number): Stmt[] {
  const lg = t.league_id as string, tid = t.id as string, out: Stmt[] = [];
  const lineage = one<{ lineage_id: string }>(db, `SELECT lineage_id FROM league WHERE id = ?`, lg)!.lineage_id;
  for (const i of db.all<Row>(`SELECT * FROM trade_item WHERE trade_id = ?`, [tid])) {
    if (i.player_id) {
      const e = one<{ team_id: string }>(db, `SELECT team_id FROM roster_entry WHERE league_id = ? AND player_id = ?`, lg, i.player_id as string);
      if (e?.team_id === i.to_team_id) out.push(stmt(`UPDATE roster_entry SET team_id = ?, slot = ?, acquired_at = ? WHERE league_id = ? AND player_id = ?`, i.from_team_id as string, BENCH, now, lg, i.player_id as string));
    } else if (i.pick_season !== null) out.push(stmt(`UPDATE pick_owner SET owner_team_id = ? WHERE id = ?`, i.from_team_id as string, `${lineage}:${i.pick_season}:${i.pick_round}:${i.pick_original_team_id}`));
  }
  out.push(stmt(`UPDATE trade SET status = 'reversed', reason = 'The commissioner reversed this trade.' WHERE id = ?`, tid),
    ...notify(lg, managersOf(db, lg, [t.proposer_team_id as string, t.receiver_team_id as string]), `trade-reversed:${tid}`, "trade", "A trade was reversed", "", `/league/${lg}/trades/${tid}`, now));
  return out;
}

// ---- hooks -----------------------------------------------------------------------------------------------------------------------------------------
/** onWrite of `trade`. The status the client writes is a REQUEST ("I accept"); what the trade becomes is decided here. */
export function tradeHook(c: PolicyCtx) {
  const now = c.now, a = (c.after ?? c.before)!, lg = a.league_id as string, tid = a.id as string, s = settingsOf(c.db, lg);
  if (c.op === "i") {
    const expires = now + s.tradeExpireHours * HOUR;
    return apply(c.db, [stmt(`UPDATE trade SET created_at = ?, expires_at = ?, responded_at = NULL, review_ends_at = NULL, completed_at = NULL, reason = NULL WHERE id = ?`, now, expires, tid), setTimer(`trade:${tid}`, "trade", expires),
      ...notify(lg, managersOf(c.db, lg, [a.receiver_team_id as string]), `trade-proposed:${tid}`, "trade", "New trade offer", "", `/league/${lg}/trades/${tid}`, now)]);
  }
  if (c.op !== "u") return;
  const from = c.before!.status as string, to = a.status as string;
  if (from === to) return;
  const teams = [a.proposer_team_id as string, a.receiver_team_id as string];
  const refuse = (why: string) => { throw new Reject("policy", why); };
  if (from === "proposed" && to === "review") {
    const why = tradeProblem(c.db, a); if (why) refuse(why);
    if (s.tradeReviewHours <= 0) return apply(c.db, executeEffects(c.db, a, now, c.principal.userId));
    const ends = now + s.tradeReviewHours * HOUR;
    return apply(c.db, [stmt(`UPDATE trade SET responded_at = ?, review_ends_at = ? WHERE id = ?`, now, ends, tid), setTimer(`trade:${tid}`, "trade", ends),
      ...notify(lg, allMembers(c.db, lg), `trade-review:${tid}`, "trade", "A trade is in review", "Veto it before the review ends.", `/league/${lg}/trades/${tid}`, now)]);
  }
  if (from === "review" && to === "completed") { const why = tradeProblem(c.db, a); if (why) refuse(why); return apply(c.db, executeEffects(c.db, a, now, c.principal.userId)); }
  if (from === "completed" && to === "reversed") return apply(c.db, reverseEffects(c.db, a, now));
  if (to === "rejected" || to === "canceled" || to === "vetoed") return apply(c.db, [clearTimer(`trade:${tid}`), ...notify(lg, managersOf(c.db, lg, teams), `trade-${to}:${tid}`, "trade", `Trade ${to}`, "", `/league/${lg}/trades/${tid}`, now)]);
}

/** onWrite of `trade_vote`: enough vetoes stop a trade that is in review. */
export function tradeVoteHook(c: PolicyCtx) {
  const v = c.after;
  if (!v) return;
  const t = one(c.db, `SELECT * FROM trade WHERE id = ?`, v.trade_id as string);
  if (!t || t.status !== "review") return;
  const vetoes = one<{ n: number }>(c.db, `SELECT count(*) n FROM trade_vote WHERE trade_id = ? AND veto = 1`, t.id as string)!.n;
  if (vetoes < settingsOf(c.db, t.league_id as string).tradeVetoVotes) return;
  apply(c.db, [stmt(`UPDATE trade SET status = 'vetoed', reason = 'The league vetoed this trade.' WHERE id = ?`, t.id as string), clearTimer(`trade:${t.id}`),
    ...notify(t.league_id as string, managersOf(c.db, t.league_id as string, [t.proposer_team_id as string, t.receiver_team_id as string]), `trade-vetoed:${t.id}`, "trade", "Trade vetoed", "", `/league/${t.league_id}/trades/${t.id}`, c.now)]);
}

/** Alarm: offers that ran out expire; reviews that ended finish (or fail, if the rosters moved meanwhile). */
export function runTradeTimers(core: HubCore, now: number) {
  let prev = "";
  for (let guard = 0; guard < 2000; guard++) {
    const due = one<{ id: string }>(core.db, `SELECT id FROM timer WHERE kind = 'trade' AND due_at <= ? ORDER BY due_at LIMIT 1`, now);
    if (!due || due.id === prev) return; // nothing due, or the last commit was a retry that changed nothing
    prev = due.id;
    const t = one(core.db, `SELECT * FROM trade WHERE id = ?`, due.id.slice("trade:".length));
    const done = (key: string, stmts: Stmt[]) => commit(core, `${key}:${due.id}`, [...stmts, clearTimer(due.id)]);
    if (!t) { done("trade-orphan", []); continue; }
    const lg = t.league_id as string, teams = [t.proposer_team_id as string, t.receiver_team_id as string];
    if (t.status === "proposed") done("trade-expired", [stmt(`UPDATE trade SET status = 'expired', reason = 'The offer ran out.' WHERE id = ?`, t.id as string), ...notify(lg, managersOf(core.db, lg, teams), `trade-expired:${t.id}`, "trade", "A trade offer expired", "", `/league/${lg}/trades/${t.id}`, now)]);
    else if (t.status === "review") {
      const why = tradeProblem(core.db, t);
      done("trade-finish", why ? [stmt(`UPDATE trade SET status = 'failed', reason = ? WHERE id = ?`, why, t.id as string)] : executeEffects(core.db, t, now, null));
    } else done("trade-stale", []);
  }
}
