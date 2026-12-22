/**
 * What the screens show, computed on the device from the slices it holds. Reads are local SQL (or Drizzle) on each scope; where Zero
 * joined across the league's and the sport's data (a roster with its stat lines), the join is here, in JS, between two local databases.
 */
import type { DeltaDb } from "../../src/client/api.ts";

const num = (json: string | null, key = "pts") => (json ? (JSON.parse(json) as Record<string, number>)[key] ?? 0 : 0);

export interface RosterLine { playerId: string; name: string; position: string; slot: string; proTeamId: string; locked: boolean; kickoffAt: number | null; projected: number | null; injury: string | null }
/** Bench and start: my roster with the lock, the kickoff and the projection of the week. */
export async function lineupView(league: DeltaDb, sport: DeltaDb | undefined, teamId: string, seasonId: string, period: number): Promise<RosterLine[]> {
  const roster = await league.query<any>(`SELECT r.player_id, r.slot, p.name, p.position, p.pro_team_id FROM roster_entry r JOIN player p ON p.id = r.player_id WHERE r.team_id = ? ORDER BY r.slot, p.name`, [teamId]);
  const locked = new Set((await league.query<any>(`SELECT player_id FROM lineup_lock WHERE team_id = ? AND period = ?`, [teamId, period])).map((l) => l.player_id));
  const kickoff = new Map<string, number>(), proj = new Map<string, number>(), injury = new Map<string, string>();
  if (sport) {
    for (const g of await sport.query<any>(`SELECT home_team_id h, away_team_id a, kickoff_at k FROM game WHERE season_id = ? AND period = ?`, [seasonId, period])) { kickoff.set(g.h, g.k); kickoff.set(g.a, g.k); }
    for (const p of await sport.query<any>(`SELECT player_id, stats FROM projection WHERE season_id = ? AND period = ?`, [seasonId, period])) proj.set(p.player_id, num(p.stats));
    for (const p of await sport.query<any>(`SELECT id, injury_status FROM player WHERE injury_status IS NOT NULL`)) injury.set(p.id, p.injury_status);
  }
  return roster.map((r) => ({ playerId: r.player_id, name: r.name, position: r.position, slot: r.slot, proTeamId: r.pro_team_id, locked: locked.has(r.player_id), kickoffAt: kickoff.get(r.pro_team_id) ?? null, projected: proj.get(r.player_id) ?? null, injury: injury.get(r.player_id) ?? null }));
}

/** The draft room: who is on the clock, the board, my queue (taken players filtered out), the best available with injury news. */
export async function draftBoard(league: DeltaDb, sport: DeltaDb | undefined, teamId: string | null) {
  const d = (await league.query<any>(`SELECT * FROM draft`))[0];
  const order: string[] = JSON.parse(d.order);
  const picks = await league.query<any>(`SELECT k.overall, k.team_id, k.player_id, k.auto, p.name, p.position FROM draft_pick k JOIN player p ON p.id = k.player_id ORDER BY k.overall`);
  const taken = new Set(picks.map((p) => p.player_id));
  const queue = (await league.query<any>(`SELECT q.player_id, p.name FROM draft_queue q JOIN player p ON p.id = q.player_id WHERE q.team_id = ? ORDER BY q.rank`, [teamId])).filter((q) => !taken.has(q.player_id));
  const injury = new Map<string, string>(sport ? (await sport.query<any>(`SELECT id, injury_status FROM player WHERE injury_status IS NOT NULL`)).map((p) => [p.id, p.injury_status]) : []);
  const best = (await league.query<any>(`SELECT id, name, position, adp FROM player WHERE active = 1 AND adp IS NOT NULL ORDER BY adp LIMIT 60`)).filter((p) => !taken.has(p.id)).slice(0, 10).map((p) => ({ ...p, injury: injury.get(p.id) ?? null }));
  const n = order.length, round = Math.ceil(d.current_pick / n), idx = (d.current_pick - 1) % n;
  return { status: d.status as string, currentPick: d.current_pick as number, deadline: d.pick_deadline_at as number | null, onClock: d.status === "complete" ? null : order[round % 2 === 1 ? idx : n - 1 - idx], picks, queue, best };
}

/** One matchup, live: each side's starters with their points so far this week (from the sport scope's stat lines). */
export async function matchupView(league: DeltaDb, sport: DeltaDb, matchupId: string, seasonId: string, period: number) {
  const m = (await league.query<any>(`SELECT * FROM matchup WHERE id = ?`, [matchupId]))[0];
  const stats = new Map<string, number>();
  for (const s of await sport.query<any>(`SELECT player_id, stats FROM player_game_stat WHERE season_id = ? AND period = ?`, [seasonId, period])) stats.set(s.player_id, num(s.stats));
  const side = async (teamId: string) => {
    const starters = await league.query<any>(`SELECT r.player_id, r.slot, p.name FROM roster_entry r JOIN player p ON p.id = r.player_id WHERE r.team_id = ? AND r.slot NOT IN ('BN', 'IR') ORDER BY r.slot`, [teamId]);
    const lines = starters.map((r) => ({ playerId: r.player_id, name: r.name, slot: r.slot, points: stats.get(r.player_id) ?? 0 }));
    return { teamId, lines, total: Math.round(lines.reduce((a, l) => a + l.points, 0) * 10) / 10 };
  };
  return { id: m.id as string, period, home: await side(m.home_team_id), away: await side(m.away_team_id) };
}

/** Trades: every offer with its items named, its votes, and what the hub made of it. */
export async function tradesView(league: DeltaDb) {
  const trades = await league.query<any>(`SELECT * FROM trade ORDER BY created_at DESC`);
  const items = await league.query<any>(`SELECT i.trade_id, i.from_team_id, i.to_team_id, p.name FROM trade_item i LEFT JOIN player p ON p.id = i.player_id`);
  const votes = await league.query<any>(`SELECT trade_id, team_id, veto FROM trade_vote`);
  return trades.map((t) => ({ id: t.id as string, status: t.status as string, reason: t.reason as string | null, reviewEndsAt: t.review_ends_at as number | null, expiresAt: t.expires_at as number, items: items.filter((i) => i.trade_id === t.id).map((i) => ({ from: i.from_team_id as string, to: i.to_team_id as string, name: i.name as string })), vetoes: votes.filter((v) => v.trade_id === t.id && v.veto).length }));
}

/** Players and waivers: free agents (not rostered) with the week's projection and when a dropped player clears; my claims and the decided ones. */
export async function waiversView(league: DeltaDb, sport: DeltaDb | undefined, teamId: string | null, seasonId: string, period: number) {
  const proj = new Map<string, number>(sport ? (await sport.query<any>(`SELECT player_id, stats FROM projection WHERE season_id = ? AND period = ?`, [seasonId, period])).map((p) => [p.player_id, num(p.stats)]) : []);
  const free = await league.query<any>(`SELECT p.id, p.name, p.position, w.until FROM player p LEFT JOIN player_waiver w ON w.player_id = p.id WHERE p.active = 1 AND p.id NOT IN (SELECT player_id FROM roster_entry) ORDER BY p.adp LIMIT 40`);
  const claims = await league.query<any>(`SELECT c.id, c.team_id, c.status, c.reason, c.bid, c.rank, p.name FROM waiver_claim c JOIN player p ON p.id = c.add_player_id ORDER BY c.created_at DESC`);
  return { free: free.map((f) => ({ id: f.id as string, name: f.name as string, position: f.position as string, onWaiversUntil: f.until as number | null, projected: proj.get(f.id) ?? null })), mine: claims.filter((c) => c.team_id === teamId && c.status === "pending"), decided: claims.filter((c) => c.status !== "pending" && c.status !== "canceled") };
}

/** Standings from the finished matchups: wins, losses, points for. */
export async function standings(league: DeltaDb) {
  const teams = await league.query<any>(`SELECT id, name FROM fantasy_team`);
  const done = await league.query<any>(`SELECT home_team_id h, away_team_id a, home_points hp, away_points ap FROM matchup WHERE final = 1`);
  const t = new Map(teams.map((x) => [x.id as string, { teamId: x.id as string, name: x.name as string, wins: 0, losses: 0, ties: 0, pointsFor: 0 }]));
  for (const m of done) {
    const h = t.get(m.h)!, a = t.get(m.a)!;
    h.pointsFor += m.hp; a.pointsFor += m.ap;
    if (m.hp > m.ap) { h.wins++; a.losses++; } else if (m.hp < m.ap) { a.wins++; h.losses++; } else { h.ties++; a.ties++; }
  }
  return [...t.values()].sort((x, y) => y.wins - x.wins || y.pointsFor - x.pointsFor);
}

/** The commissioner's conflict review: every refused write, who made it, what they tried, why it was refused, and the row as it was. */
export async function conflictReview(league: DeltaDb) {
  const rows = await league.query<any>(`SELECT c.id, c.user_id, c.reason, c.detail, c.status, c.tbl, c.pk, c.attempted, c."current" cur, c.arrived_at, m.team_id, t.name team FROM dd_conflict c LEFT JOIN league_member m ON m.user_id = c.user_id LEFT JOIN fantasy_team t ON t.id = m.team_id ORDER BY c.arrived_at DESC`);
  return rows.map((r) => ({ id: r.id as string, userId: r.user_id as string, team: (r.team as string | null) ?? null, reason: r.reason as string, detail: r.detail as string, status: r.status as string, table: r.tbl as string | null, ops: (JSON.parse(r.attempted) as Array<{ t: string; o: string }>).map((o) => `${o.o}:${o.t}`), current: r.cur ? JSON.parse(r.cur) : null }));
}
