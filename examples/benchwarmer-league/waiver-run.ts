/**
 * PROTOTYPE 3: waiver claims and their processing.
 *
 *   claim     a plain INSERT into waiver_claim (a pending claim is private to its team); edit/cancel/reorder are plain UPDATE/DELETE of pending claims
 *   run       a timer row (`waivers:<league>`) at the league's process hour; the alarm resolves every claim whose player has cleared, in one
 *             commit: winners, losers (with the reason), the rosters, the drops going onto waivers, FAAB, rolling priority, the activity log
 *   results   rows (status, reason, processed_at on the claim): every device sees them arrive as ordinary diffs
 *
 * The resolver is the same pure function the app uses to show "who would win" (logic.ts `resolveClaims`).
 */
import type { Row } from "../../src/core/db.ts";
import type { HubCore } from "../../src/server/core.ts";
import { commit, logTx, managersOf, notify, one, putOnWaivers, setTimer, settingsOf, stmt, type Reader, type Stmt } from "./effects.ts";
import { BENCH, dropWaiverUntil, nextDailyRun, placeFor, resolveClaims, rosterLimit, type Claim, type ClaimResult } from "./logic.ts";

interface Held { playerId: string; slot: string; position: string }

/** What a waiver run does to the league, as statements, and what each claim got. Reads only; applies nothing. */
export function waiverRunEffects(db: Reader, leagueId: string, now: number): { stmts: Stmt[]; results: ClaimResult[] } {
  const s = settingsOf(db, leagueId), faabLeague = s.waiver.type === "faab", limit = rosterLimit(s);
  const teams = db.all<{ id: string; name: string; waiver_priority: number; faab_remaining: number }>(`SELECT id, name, waiver_priority, faab_remaining FROM fantasy_team WHERE league_id = ? ORDER BY waiver_priority`, [leagueId]);
  const faab = new Map(teams.map((t) => [t.id, t.faab_remaining]));
  const rosters = new Map<string, Held[]>(teams.map((t) => [t.id, []]));
  const owner = new Map<string, string>(), position = new Map<string, string>();
  for (const r of db.all<{ team_id: string; player_id: string; slot: string; position: string }>(`SELECT r.team_id, r.player_id, r.slot, p.position FROM roster_entry r JOIN player p ON p.id = r.player_id WHERE r.league_id = ?`, [leagueId])) {
    rosters.get(r.team_id)?.push({ playerId: r.player_id, slot: r.slot, position: r.position }); owner.set(r.player_id, r.team_id);
  }
  const until = new Map(db.all<{ player_id: string; until: number }>(`SELECT player_id, until FROM player_waiver WHERE league_id = ?`, [leagueId]).map((w) => [w.player_id, w.until]));
  const all = db.all<Row>(`SELECT * FROM waiver_claim WHERE league_id = ? AND status = 'pending' ORDER BY created_at, id`, [leagueId]);
  // a claim is decided when its player has cleared; claims on a player still on waivers wait for a later run
  const ripe = all.filter((c) => (until.get(c.add_player_id as string) ?? 0) <= now);
  const claims: Claim[] = ripe.map((c) => ({ id: c.id as string, teamId: c.team_id as string, addPlayerId: c.add_player_id as string, dropPlayerId: (c.drop_player_id as string | null) ?? null, bid: c.bid as number, rank: c.rank as number, createdAt: c.created_at as number }));
  const dropUntil = dropWaiverUntil(s.waiver, now);
  const out: Stmt[] = [], byId = new Map(claims.map((c) => [c.id, c]));
  const posOf = (id: string) => position.get(id) ?? (position.set(id, one<{ position: string }>(db, `SELECT position FROM player WHERE id = ?`, id)?.position ?? ""), position.get(id)!);

  const { results, priority } = resolveClaims({
    type: s.waiver.type, rolling: s.waiver.rolling, priority: teams.map((t) => t.id), claims,
    check: (c) => {
      if (owner.has(c.addPlayerId)) return "lost: That player is on a roster now.";
      const mine = rosters.get(c.teamId)!;
      if (c.dropPlayerId && !mine.some((r) => r.playerId === c.dropPlayerId)) return "The player you offered to drop is no longer on your team.";
      if (mine.length - (c.dropPlayerId ? 1 : 0) >= limit) return "Your roster is full.";
      if (faabLeague && c.bid > (faab.get(c.teamId) ?? 0)) return "You do not have that much FAAB left.";
      return null;
    },
    award: (c) => {
      const mine = rosters.get(c.teamId)!;
      if (c.dropPlayerId) {
        mine.splice(mine.findIndex((r) => r.playerId === c.dropPlayerId), 1); owner.delete(c.dropPlayerId);
        out.push(stmt(`DELETE FROM roster_entry WHERE league_id = ? AND player_id = ?`, leagueId, c.dropPlayerId), ...putOnWaivers(s, leagueId, c.dropPlayerId, dropUntil));
      }
      const slot = placeFor(s, mine, posOf(c.addPlayerId)) ?? BENCH;
      mine.push({ playerId: c.addPlayerId, slot, position: posOf(c.addPlayerId) }); owner.set(c.addPlayerId, c.teamId);
      out.push(stmt(`INSERT INTO roster_entry(id, league_id, team_id, player_id, slot, acquired_via, acquired_at) VALUES (?,?,?,?,?, 'waiver', ?)`, `${leagueId}:${c.addPlayerId}`, leagueId, c.teamId, c.addPlayerId, slot, now),
        logTx(leagueId, `claim:${c.id}`, c.dropPlayerId ? "add_drop" : "add", c.teamId, c.addPlayerId, c.dropPlayerId, null, now));
      if (faabLeague) faab.set(c.teamId, (faab.get(c.teamId) ?? 0) - c.bid);
    },
  });
  for (const r of results) {
    const c = byId.get(r.id)!;
    out.push(stmt(`UPDATE waiver_claim SET status = ?, reason = ?, processed_at = ? WHERE id = ?`, r.status, r.reason, now, r.id),
      ...notify(leagueId, managersOf(db, leagueId, [c.teamId]), `claim:${r.id}`, "waiver", r.status === "won" ? "You won a waiver claim" : r.status === "lost" ? "You lost a waiver claim" : "A waiver claim failed", r.reason ?? "", `/league/${leagueId}/players`, now));
  }
  for (const t of teams) if (faabLeague && faab.get(t.id) !== t.faab_remaining) out.push(stmt(`UPDATE fantasy_team SET faab_remaining = ? WHERE id = ?`, faab.get(t.id)!, t.id));
  if (!faabLeague && s.waiver.rolling) priority.forEach((id, i) => { if (teams.find((t) => t.id === id)!.waiver_priority !== i + 1) out.push(stmt(`UPDATE fantasy_team SET waiver_priority = ? WHERE id = ?`, i + 1, id)); });
  // players whose waiting period is over become free agents
  out.push(stmt(`DELETE FROM player_waiver WHERE league_id = ? AND until <= ?`, leagueId, now), setTimer(`waivers:${leagueId}`, "waivers", nextDailyRun(s.waiver.processHour, now)));
  return { stmts: out, results };
}

/** Alarm: run the waivers of every league whose run time has come (a league scope holds one league, so normally one). */
export function runWaiverTimers(core: HubCore, now: number) {
  let prev = "";
  for (let guard = 0; guard < 50; guard++) {
    const due = one<{ id: string; due_at: number }>(core.db, `SELECT id, due_at FROM timer WHERE kind = 'waivers' AND due_at <= ? ORDER BY due_at LIMIT 1`, now);
    if (!due || due.id === prev) return;
    prev = due.id;
    commit(core, `${due.id}:${due.due_at}`, waiverRunEffects(core.db, due.id.slice("waivers:".length), now).stmts);
  }
}
