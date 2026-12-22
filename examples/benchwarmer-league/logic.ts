/**
 * The league's game logic as PURE functions, shared by the client (to build a legal write and show why not) and the hub (to check it
 * again): lineup slots, draft order and autopick, waiver timing and the waiver resolver, trade-roster arithmetic. No I/O, no clock.
 * Ported in miniature from Benchwarmer's packages/league (placeFor, canPlay, autopick, resolveClaims, dropWaiverUntil, nextProcessRun).
 */
export const BENCH = "BN";
export const IR = "IR";
const DAY = 86_400_000;

// ---- settings of the synthetic league -----------------------------------------------------------------------------------------------
export interface WaiverSettings { type: "faab" | "standard"; budget: number; rolling: boolean; periodDays: number; processHour: number }
export interface Settings {
  rosterSlots: string[];
  benchSize: number;
  waiver: WaiverSettings;
  tradeReviewHours: number;
  tradeExpireHours: number;
  /** vetoes that stop a trade in review */
  tradeVetoVotes: number;
  [k: string]: unknown;
}
export const DEFAULT_SETTINGS: Settings = {
  rosterSlots: ["QB", "RB1", "RB2", "WR1", "WR2", "TE", "FLEX", "K", "DEF"], benchSize: 6,
  waiver: { type: "faab", budget: 100, rolling: true, periodDays: 1, processHour: 10 },
  tradeReviewHours: 24, tradeExpireHours: 72, tradeVetoVotes: 2,
};
/** Settings as stored (older leagues lack newer keys): defaults fill the gaps. */
export function normalizeSettings(raw: unknown): Settings {
  const r = (typeof raw === "string" ? JSON.parse(raw) : raw ?? {}) as Partial<Settings>;
  return { ...DEFAULT_SETTINGS, ...r, waiver: { ...DEFAULT_SETTINGS.waiver, ...(r.waiver ?? {}) } };
}
export const rosterLimit = (s: Settings) => s.rosterSlots.length + s.benchSize;

// ---- lineup slots ------------------------------------------------------------------------------------------------------------------
/** May a player of this position start in this slot? (Slots are ids: QB, RB1, RB2, WR1, WR2, TE, FLEX, K, DEF, BN, IR.) */
export function canPlay(slot: string, position: string): boolean {
  if (slot === BENCH || slot === IR) return true;
  if (slot === "FLEX") return position === "RB" || position === "WR" || position === "TE";
  return slot.replace(/\d+$/, "") === position;
}
/** The slot a new player goes to: the first empty starting slot he can fill, else the bench while it has room, else null (roster full). */
export function placeFor(s: Settings, roster: ReadonlyArray<{ slot: string }>, position: string): string | null {
  const taken = new Set(roster.map((r) => r.slot));
  for (const slot of s.rosterSlots) if (!taken.has(slot) && canPlay(slot, position)) return slot;
  return roster.length < rosterLimit(s) ? BENCH : null;
}
/**
 * Moving `playerId` to `slot`: the writes, in an order whose every intermediate state is legal under UNIQUE(team, starting slot).
 * If another player holds the slot he swaps into the first slot of the mover (or the bench when he cannot play there).
 */
export function lineupMove(roster: ReadonlyArray<{ playerId: string; slot: string; position: string }>, playerId: string, slot: string): Array<{ playerId: string; slot: string }> | string {
  const me = roster.find((r) => r.playerId === playerId);
  if (!me) return "that player is not on your team";
  if (me.slot === slot) return [];
  if (!canPlay(slot, me.position)) return `a ${me.position} cannot play ${slot}`;
  const other = slot === BENCH || slot === IR ? undefined : roster.find((r) => r.slot === slot);
  if (!other) return [{ playerId, slot }];
  const back = canPlay(me.slot, other.position) ? me.slot : BENCH;
  if (me.slot === BENCH || me.slot === IR || back === BENCH) return [{ playerId: other.playerId, slot: BENCH }, { playerId, slot }];
  return [{ playerId: other.playerId, slot: BENCH }, { playerId, slot }, { playerId: other.playerId, slot: back }];
}
/** The best legal lineup for the roster (highest `rank` value first, then fill the flex): Benchwarmer's lineup.auto. */
export function autoLineup(s: Settings, roster: ReadonlyArray<{ playerId: string; position: string; score: number }>): Map<string, string> {
  const out = new Map<string, string>();
  const left = [...roster].sort((a, b) => b.score - a.score);
  // dedicated slots first, FLEX last, so a flex-eligible player is not wasted
  for (const slot of [...s.rosterSlots].sort((a, b) => Number(a === "FLEX") - Number(b === "FLEX"))) {
    const i = left.findIndex((p) => canPlay(slot, p.position));
    if (i >= 0) out.set(left.splice(i, 1)[0].playerId, slot);
  }
  for (const p of left) out.set(p.playerId, BENCH);
  return out;
}

// ---- the draft ------------------------------------------------------------------------------------------------------------------------
/** Snake order: which team is on the clock for this overall pick. */
export function teamOnClock(order: string[], overall: number): string {
  const n = order.length, round = Math.ceil(overall / n), idx = (overall - 1) % n;
  return round % 2 === 1 ? order[idx] : order[n - 1 - idx];
}
/**
 * The pick the clock makes for a team: the first player in its queue who is still there, else the best ADP left (lowest number) among
 * the positions the roster still has room for, else simply the best left.
 */
export function autopick(input: { queue: string[]; available: ReadonlyArray<{ id: string; adp: number | null; position: string }>; roster: ReadonlyArray<{ position: string }>; s: Settings }): string | null {
  const free = new Map(input.available.map((p) => [p.id, p]));
  for (const id of input.queue) if (free.has(id)) return id;
  const ranked = [...free.values()].sort((a, b) => (a.adp ?? 1e9) - (b.adp ?? 1e9) || a.id.localeCompare(b.id));
  const fits = ranked.find((p) => roomFor(input.s, input.roster, p.position));
  return (fits ?? ranked[0])?.id ?? null;
}
/** Kickers and defences only once the starters of the other positions are filled: the usual "do not draft a K in round 2". */
function roomFor(s: Settings, roster: ReadonlyArray<{ position: string }>, position: string): boolean {
  if (position !== "K" && position !== "DEF") return true;
  const have = roster.filter((r) => r.position === position).length;
  const want = s.rosterSlots.filter((x) => x.replace(/\d+$/, "") === position).length;
  const core = s.rosterSlots.filter((x) => !["K", "DEF"].includes(x.replace(/\d+$/, ""))).length;
  const cores = roster.filter((r) => r.position !== "K" && r.position !== "DEF").length;
  return cores >= core && have < want;
}

// ---- waivers ------------------------------------------------------------------------------------------------------------------------------
/** The next run at `hour` (UTC) strictly after `from`. (Benchwarmer resolves the league's time zone; the synthetic league is UTC.) */
export function nextDailyRun(hour: number, from: number): number {
  const d = new Date(from); d.setUTCHours(hour, 0, 0, 0);
  return d.getTime() > from ? d.getTime() : d.getTime() + DAY;
}
/** When a player dropped at `now` clears waivers (null: straight to free agency). */
export function dropWaiverUntil(w: WaiverSettings, now: number): number | null {
  return w.periodDays <= 0 ? null : nextDailyRun(w.processHour, now + w.periodDays * DAY - 60_000);
}
export interface Claim { id: string; teamId: string; addPlayerId: string; dropPlayerId: string | null; bid: number; rank: number; createdAt: number }
export interface ClaimResult { id: string; status: "won" | "lost" | "failed"; reason: string | null }
/**
 * Award claims. Standard: walk the teams in priority order, the first team whose best remaining claim still works wins it and (rolling)
 * moves to the back. FAAB: the highest bid on any player wins, ties to priority, and the bid is the caller's to deduct in `award`.
 * `check` says whether a claim can still happen given what was awarded so far (null = yes, "lost: ..." = lost, anything else = failed).
 */
export function resolveClaims(input: { type: WaiverSettings["type"]; rolling: boolean; priority: string[]; claims: Claim[]; check(c: Claim): string | null; award(c: Claim): void }): { results: ClaimResult[]; priority: string[] } {
  const results = new Map<string, ClaimResult>();
  let priority = [...input.priority];
  const pending = () => input.claims.filter((c) => !results.has(c.id));
  const rankOf = (team: string) => { const i = priority.indexOf(team); return i < 0 ? priority.length : i; };
  const byTeamRank = (a: Claim, b: Claim) => a.rank - b.rank || a.createdAt - b.createdAt;
  const faab = input.type === "faab";
  for (let guard = 0; guard < 10_000; guard++) {
    for (const c of pending()) {
      const why = input.check(c);
      if (why) results.set(c.id, { id: c.id, status: why.startsWith("lost:") ? "lost" : "failed", reason: why.replace(/^lost:\s*/, "") });
    }
    const open = pending();
    if (!open.length) break;
    let winner: Claim | undefined;
    if (faab) winner = [...open].sort((a, b) => b.bid - a.bid || rankOf(a.teamId) - rankOf(b.teamId) || byTeamRank(a, b))[0];
    else for (const team of [...priority, ...new Set(open.map((c) => c.teamId))]) { const mine = open.filter((c) => c.teamId === team).sort(byTeamRank); if (mine.length) { winner = mine[0]; break; } }
    if (!winner) break;
    input.award(winner);
    results.set(winner.id, { id: winner.id, status: "won", reason: null });
    for (const c of pending()) if (c.addPlayerId === winner.addPlayerId) results.set(c.id, { id: c.id, status: "lost", reason: "Another team had a higher claim." });
    if (input.rolling && !faab) priority = [...priority.filter((t) => t !== winner!.teamId), winner.teamId];
  }
  return { results: input.claims.map((c) => results.get(c.id) ?? { id: c.id, status: "failed", reason: "Not processed." }), priority };
}

// ---- votes ----------------------------------------------------------------------------------------------------------------------------------
/** Tally of a poll or a rule vote: who leads and whether it is tied. */
export function tally(choices: number[], options: number): { counts: number[]; leaders: number[]; tied: boolean } {
  const counts = Array.from({ length: options }, () => 0);
  for (const c of choices) if (c >= 0 && c < options) counts[c]++;
  const top = Math.max(...counts, 0);
  const leaders = counts.flatMap((n, i) => (n === top && top > 0 ? [i] : []));
  return { counts, leaders, tied: leaders.length > 1 };
}
