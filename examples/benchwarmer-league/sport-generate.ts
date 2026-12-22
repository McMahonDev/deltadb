/**
 * SYNTHETIC reference data for one sport, shaped like the real thing and consistent with the league generator's players: the same ids,
 * positions and ADP, extended with the fields only the sport scope has. Deterministic. Rows come out in foreign-key order.
 */
import type { Row } from "../../src/core/db.ts";
import { rng, type Generated } from "./generate.ts";

export interface SportOpts { seed?: number; weeks?: number; playedWeeks?: number; now?: number; playsPerGame?: number; tail?: number }
export interface SportData { seasonId: string; rows: Array<{ t: string; row: Row }>; gameIds: string[]; counts: Record<string, number> }
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function generateSport(league: Pick<Generated, "rows">, o: SportOpts = {}): SportData {
  const r = rng(o.seed ?? 3), now = o.now ?? 1_700_000_000_000, weeks = o.weeks ?? 18, played = o.playedWeeks ?? 6, plays = o.playsPerGame ?? 24, tail = o.tail ?? 6;
  const seasonId = "nfl-2026", rows: SportData["rows"] = [], add = (t: string, row: Row) => rows.push({ t, row });
  const WEEK = 7 * 86_400_000, start = now - played * WEEK;
  add("season", { id: seasonId, sport: "nfl", year: 2026, starts_at: start, regular_periods: weeks, current_period: played + 1 });
  const teams = Array.from({ length: 32 }, (_, i) => `T${pad(i + 1)}`);
  for (const t of teams) add("pro_team", { id: t, sport: "nfl", abbr: t, name: `Team ${t.slice(1)}`, location: `City ${t.slice(1)}`, logo_url: null, color: null });
  const players = league.rows.filter((x) => x.t === "player").map((x) => x.row);
  for (const p of players) add("player", { id: p.id, sport: "nfl", name: p.name, first_name: "Player", last_name: String(p.id).slice(1), positions: JSON.stringify([p.position]), pro_team_id: p.pro_team_id, active: 1, injury_status: r.next() < 0.05 ? "Questionable" : null, injury_note: null, depth_order: 1, jersey: String(r.int(1, 99)), rookie_year: 2020 + r.int(0, 6), headshot_url: null, adp: p.adp, updated_at: now });
  const byTeam = new Map<string, Row[]>();
  for (const p of players) byTeam.set(p.pro_team_id as string, [...(byTeam.get(p.pro_team_id as string) ?? []), p]);
  const gameIds: string[] = [];
  const games: Array<{ id: string; period: number; home: string; away: string }> = [];
  for (let w = 1; w <= weeks; w++) {
    const ring = [...teams]; // circle method, one game per team per week
    for (let k = 0; k < w - 1; k++) ring.splice(1, 0, ring.pop()!);
    for (let i = 0; i < 16; i++) {
      const home = ring[i], away = ring[31 - i], id = `g${pad(w)}${pad(i)}`;
      const final = w <= played, kickoff = start + (w - 1) * WEEK + (i % 3) * 3_600_000 * 4;
      gameIds.push(id); games.push({ id, period: w, home, away });
      add("game", { id, sport: "nfl", season_id: seasonId, period: w, kickoff_at: kickoff, home_team_id: home, away_team_id: away, status: final ? "final" : "scheduled", clock: null, quarter: final ? 4 : null, status_detail: final ? "Final" : null, home_score: final ? r.int(6, 40) : 0, away_score: final ? r.int(6, 40) : 0, home_win_prob: null, updated_at: now });
    }
  }
  for (const g of games) {
    if (g.period <= played) {
      for (const side of [g.home, g.away]) for (const p of byTeam.get(side) ?? []) add("player_game_stat", { id: `${p.id}:${g.id}`, player_id: p.id, game_id: g.id, season_id: seasonId, period: g.period, stats: JSON.stringify({ pts: Math.round(r.next() * 300) / 10 }), updated_at: now });
      for (let k = 1; k <= plays; k++) add("game_play", { id: `${g.id}:${k}`, game_id: g.id, season_id: seasonId, period: g.period, seq: k, at: now - (played - g.period) * WEEK + k * 60_000, kind: "play", text: `Play ${k} of ${g.id}`, player_id: null, tail: k > plays - tail ? 1 : 0 });
    }
    for (const side of [g.home, g.away]) for (const p of byTeam.get(side) ?? []) add("projection", { id: `${p.id}:${seasonId}:${g.period}:model`, player_id: p.id, season_id: seasonId, period: g.period, source: "model", stats: JSON.stringify({ pts: Math.round(r.next() * 200) / 10 }), updated_at: now });
  }
  const counts: Record<string, number> = {};
  for (const x of rows) counts[x.t] = (counts[x.t] ?? 0) + 1;
  return { seasonId, rows, gameIds, counts };
}
