/**
 * SYNTHETIC league data: no real Benchwarmer data is read or copied. Deterministic (seeded), shaped like the real thing: a roster-sized
 * league with a snake draft, a round-robin schedule, weekly stats, waivers, a trade and the activity feed.
 *
 * Rows come out in foreign-key order, as `{ t: table, row }` with SQL column names, ready for the hub's `ingestRows` / `importBatch`.
 */
import type { Row } from "../../src/core/db.ts";
import { nextDailyRun, teamOnClock } from "./logic.ts";

export interface LeagueOpts {
  seed?: number;
  leagueId?: string;
  teams?: number;
  rounds?: number;
  players?: number;
  /** the schedule has this many weeks; `playedWeeks` of them are finished (inseason only) */
  weeks?: number;
  playedWeeks?: number;
  /** predraft: players, league, teams, members, a scheduled draft. inseason: the draft was run too, plus schedule, stats, waivers, a trade */
  stage?: "predraft" | "inseason";
  now?: number;
}
export interface Generated {
  leagueId: string;
  /** user ids; users[0] is the commissioner, users[i] manages teamIds[i] */
  users: string[];
  teamIds: string[];
  playerIds: string[];
  rows: Array<{ t: string; row: Row }>;
  counts: Record<string, number>;
}

/** mulberry32: small, fast, deterministic */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)] };
}

const POSITIONS: Array<[string, number]> = [["QB", 0.1], ["RB", 0.25], ["WR", 0.3], ["TE", 0.12], ["K", 0.08], ["DEF", 0.15]];
const STARTERS = ["QB", "RB1", "RB2", "WR1", "WR2", "TE", "FLEX", "K", "DEF"];
const SETTINGS = { scoring: "ppr", rosterSlots: STARTERS, benchSize: 6, waiver: { type: "faab", budget: 100, rolling: true, periodDays: 1, processHour: 10 }, playoffTeams: 4, tradeReviewHours: 24, tradeExpireHours: 72, tradeVetoVotes: 2 };
const json = (v: unknown) => JSON.stringify(v);
const pad = (n: number, w = 3) => String(n).padStart(w, "0");

export function generateLeague(o: LeagueOpts = {}): Generated {
  const r = rng(o.seed ?? 1);
  const leagueId = o.leagueId ?? "lg1";
  const nTeams = o.teams ?? 8, rounds = o.rounds ?? 15, nPlayers = o.players ?? Math.max(nTeams * rounds + 60, 120);
  const weeks = o.weeks ?? 14, played = o.stage === "inseason" ? (o.playedWeeks ?? 6) : 0;
  const now = o.now ?? 1_700_000_000_000;
  const rows: Generated["rows"] = [];
  const add = (t: string, row: Row) => rows.push({ t, row });

  // reference data: players, best first (rank = index)
  const playerIds: string[] = [];
  const posOf = new Map<string, string>();
  for (let i = 0; i < nPlayers; i++) {
    let x = r.next(), pos = POSITIONS[POSITIONS.length - 1][0];
    for (const [p, w] of POSITIONS) { if ((x -= w) < 0) { pos = p; break; } }
    const id = `p${pad(i + 1, 4)}`;
    playerIds.push(id); posOf.set(id, pos);
    add("player", { id, name: `Player ${pad(i + 1, 4)}`, position: pos, pro_team_id: `T${pad(1 + (i % 32), 2)}`, active: 1, adp: i + 1 });
  }

  const users = Array.from({ length: nTeams }, (_, i) => `u${i + 1}`);
  const teamIds = Array.from({ length: nTeams }, (_, i) => `${leagueId}-t${i + 1}`);
  add("league", { id: leagueId, sport: "nfl", season_id: "2026", name: "Synthetic League", settings: json(SETTINGS), lineage_id: `${leagueId}-lineage`, status: o.stage === "inseason" ? "inseason" : "predraft", import_source: null, start_period: 1, created_by: users[0], created_at: now, updated_at: now });
  add("league_secret", { id: leagueId, invite_token: `tok-${leagueId}-${(o.seed ?? 1).toString(36)}` });
  teamIds.forEach((id, i) => add("fantasy_team", { id, league_id: leagueId, name: `Team ${i + 1}`, abbr: `T${i + 1}`, logo_url: null, color: null, waiver_priority: i + 1, faab_remaining: 100, autodraft: 0, auto_lineup: 0, franchise_id: id, created_at: now }));
  users.forEach((u, i) => add("league_member", { id: `${leagueId}:${u}`, league_id: leagueId, user_id: u, role: i === 0 ? "commissioner" : "manager", team_id: teamIds[i], dues_paid: i % 3 === 0 ? 0 : 1, next_dues_paid: 0, game_alerts: 1, joined_at: now }));
  add("league_invite", { id: `${leagueId}:inv1`, league_id: leagueId, email: "friend@example.invalid", invited_by: users[0], sent_at: now, accepted_at: null });

  const draft = { id: leagueId, league_id: leagueId, type: "snake", status: "scheduled", rounds, pick_seconds: 90, order: json(teamIds), current_pick: 1, pick_deadline_at: null, paused_remaining_ms: null, started_at: null, completed_at: null, scheduled_at: now + 86_400_000, order_method: "random", lottery_at: now };
  if (o.stage !== "inseason") { add("draft", draft); return done(); }

  // ---- inseason: run the draft (best available by rank, with a little noise), then the season so far ----------------------------
  const total = nTeams * rounds, available = [...playerIds], rosters = new Map<string, string[]>(teamIds.map((t) => [t, []]));
  add("draft", { ...draft, status: "complete", current_pick: total, started_at: now, completed_at: now + total * 60_000, scheduled_at: null });
  for (let overall = 1; overall <= total; overall++) {
    const team = teamOnClock(teamIds, overall), pickIdx = Math.min(available.length - 1, Math.floor(r.next() * r.next() * 6));
    const player = available.splice(pickIdx, 1)[0];
    const round = Math.ceil(overall / nTeams), at = now + overall * 60_000;
    add("draft_pick", { id: `${leagueId}:${overall}`, draft_id: leagueId, league_id: leagueId, overall, round, team_id: team, player_id: player, card_kind: null, picked_by: users[teamIds.indexOf(team)], auto: 0, picked_at: at });
    rosters.get(team)!.push(player);
  }
  for (const [team, ps] of rosters) {
    const slotsLeft = [...STARTERS];
    ps.forEach((p, i) => {
      const pos = posOf.get(p)!;
      const want = slotsLeft.findIndex((s) => s === pos || s === `${pos}1` || s === `${pos}2` || (s === "FLEX" && (pos === "RB" || pos === "WR" || pos === "TE")));
      const slot = want >= 0 ? slotsLeft.splice(want, 1)[0] : "BN";
      add("roster_entry", { id: `${leagueId}:${p}`, league_id: leagueId, team_id: team, player_id: p, slot, acquired_via: "draft", acquired_at: now + (i + 1) * 60_000 });
    });
    add("draft_queue", { id: `${team}:q1`, league_id: leagueId, team_id: team, player_id: available[0] ?? playerIds[0], rank: 1 });
  }
  add("transaction", { id: `${leagueId}:draft_complete`, league_id: leagueId, team_id: null, kind: "draft_complete", add_player_id: null, drop_player_id: null, by_user_id: null, at: now + total * 60_000 });

  // schedule: circle method round robin, repeated to fill the weeks
  const ring = [...teamIds]; if (ring.length % 2) ring.push("");
  for (let w = 1; w <= weeks; w++) {
    for (let i = 0; i < ring.length / 2; i++) {
      const home = ring[i], away = ring[ring.length - 1 - i];
      if (!home || !away) continue;
      const final = w <= played, hp = final ? Math.round(r.next() * 1500) / 10 : null, ap = final ? Math.round(r.next() * 1500) / 10 : null;
      add("matchup", { id: `${leagueId}:${w}:${i}`, league_id: leagueId, period: w, home_team_id: home, away_team_id: away, home_points: hp, away_points: ap, home_lineup: final ? json([{ playerId: rosters.get(home)![0], slot: "QB", points: hp }]) : null, away_lineup: final ? json([{ playerId: rosters.get(away)![0], slot: "QB", points: ap }]) : null, home_bench: null, away_bench: null, home_cards: null, away_cards: null, home_cats: null, away_cats: null, final: final ? 1 : 0, kind: "regular", round: null, home_seed: null, away_seed: null });
    }
    ring.splice(1, 0, ring.pop()!);
  }
  for (let w = 1; w <= played; w++) {
    for (const t of teamIds) add("team_period_stat", { id: `${t}:${w}`, league_id: leagueId, team_id: t, period: w, totals: json({ skaters: { yds: r.int(100, 600) }, goalies: {} }), games: json({ g1: 1 }), final: 1, updated_at: now + w * 7 * 86_400_000 });
    add("week_recap", { id: `${leagueId}:${w}`, league_id: leagueId, period: w, data: json({ headline: `Week ${w}` }), created_at: now + w * 7 * 86_400_000, sent_at: null });
  }
  for (const pos of ["QB", "RB", "WR", "TE"]) for (let t = 1; t <= 32; t++) add("opponent_rank", { id: `${leagueId}:T${pad(t, 2)}:${pos}`, league_id: leagueId, pro_team_id: `T${pad(t, 2)}`, position: pos, rank: t, avg_allowed: Math.round(r.next() * 300) / 10, games: played, updated_at: now });

  // waivers and one trade in flight
  const fa = available.slice(0, 4);
  fa.forEach((p, i) => add("waiver_claim", { id: `${leagueId}:wc${i + 1}`, league_id: leagueId, team_id: teamIds[i % nTeams], add_player_id: p, drop_player_id: rosters.get(teamIds[i % nTeams])!.at(-2)!, bid: r.int(0, 20), rank: 1, status: i < 2 ? "pending" : "lost", reason: null, created_at: now + 1000 * i, processed_at: null }));
  const tid = `${leagueId}:tr1`;
  add("trade", { id: tid, league_id: leagueId, proposer_team_id: teamIds[0], receiver_team_id: teamIds[1], status: "proposed", note: null, proposer_drops: "[]", receiver_drops: "[]", counter_of: null, proposed_by: users[0], created_at: now, expires_at: now + 3 * 86_400_000, responded_at: null, review_ends_at: null, completed_at: null, reason: null });
  add("trade_item", { id: `${tid}:1`, trade_id: tid, league_id: leagueId, from_team_id: teamIds[0], to_team_id: teamIds[1], player_id: rosters.get(teamIds[0])![3], card_id: null, pick_season: null, pick_round: null, pick_original_team_id: null });
  add("trade_item", { id: `${tid}:2`, trade_id: tid, league_id: leagueId, from_team_id: teamIds[1], to_team_id: teamIds[0], player_id: rosters.get(teamIds[1])![3], card_id: null, pick_season: null, pick_round: null, pick_original_team_id: null });
  // what the Worker that set the league up also writes: the trade offer runs out at its expiry, the waivers run at the process hour
  add("timer", { id: `trade:${tid}`, kind: "trade", due_at: now + 3 * 86_400_000 });
  add("timer", { id: `waivers:${leagueId}`, kind: "waivers", due_at: nextDailyRun(10, now) });
  return done();

  function done(): Generated {
    const counts: Record<string, number> = {};
    for (const x of rows) counts[x.t] = (counts[x.t] ?? 0) + 1;
    return { leagueId, users, teamIds, playerIds, rows, counts };
  }
}

/** Synthetic rows for one user's own scope. */
export function generateUser(userId: string, o: { leagueId?: string; notifications?: number; now?: number } = {}): Array<{ t: string; row: Row }> {
  const now = o.now ?? 1_700_000_000_000, out: Array<{ t: string; row: Row }> = [];
  for (let i = 0; i < (o.notifications ?? 5); i++) out.push({ t: "notification", row: { id: `${userId}:n${i + 1}`, user_id: userId, league_id: o.leagueId ?? null, kind: "trade_proposed", title: `Notification ${i + 1}`, body: "synthetic", url: null, created_at: now + i * 1000, read_at: null, pushed_at: null } });
  out.push({ t: "user_layout", row: { id: `${userId}:home`, user_id: userId, key: "home", layout: json({ widgets: [{ id: "matchup", x: 0, y: 0, w: 2, h: 2 }] }), updated_at: now } });
  return out;
}
