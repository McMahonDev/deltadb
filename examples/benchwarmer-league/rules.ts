/**
 * Server-side rules for the Benchwarmer league scope: who may read which rows, which writes clients may make, and the invariants that
 * used to live in Zero custom mutators (packages/zero/src/mutators.ts). Hub-only: never imported by a client bundle.
 *
 * The hard invariants are not here: they are SQL constraints in schema.ts (one owner per player: UNIQUE(league_id, player_id) on
 * roster_entry; one pick per slot: UNIQUE(draft_id, overall); status enums: CHECK). The rules below are what SQL cannot say: turn order,
 * roles, privacy, state machines.
 */
import { all, defineRules, eq, ne, or, Reject, type PolicyCtx, type Principal, type TableRules } from "../../src/schema/index.ts";
import type { Row } from "../../src/core/db.ts";
import { leagueSchema } from "./index.ts";
import { draftHook, draftPolicy, pickHook } from "./draft-clock.ts";
import { apply, logTx, one, putOnWaivers, settingsOf, stmt } from "./effects.ts";
import { canPlay, dropWaiverUntil, rosterLimit, teamOnClock } from "./logic.ts";
import { tradeHook, tradeVoteHook } from "./trade-exec.ts";

/** The principal of a league socket: what the hub looks up in league_member when a socket connects. */
export interface LeaguePrincipal extends Principal { role: "commissioner" | "manager" | "co_manager"; teamId: string | null }
export const isCommish = (p: Principal) => p.role === "commissioner";
const teamOf = (p: Principal) => (p.teamId as string | null) ?? null;
const changed = (c: PolicyCtx): string[] => (c.before && c.after ? Object.keys(c.after).filter((k) => JSON.stringify(c.before![k]) !== JSON.stringify(c.after![k])) : []);
const ok = true as const;

/** commissioner-only table: every client write must come from the commissioner. */
const commissioner = (what: string) => (c: PolicyCtx) => (isCommish(c.principal) ? ok : `only the commissioner can ${what}`);
/** a manager acts on rows of their own team; the commissioner may act on any team. */
const ownTeam = (teamId: unknown, p: Principal) => isCommish(p) || (teamOf(p) !== null && teamOf(p) === teamId);
/** read: own team's rows, or everything for the commissioner. */
const teamPrivate = (p: Principal) => (isCommish(p) ? all : eq("team_id", teamOf(p) ?? "-"));

export { teamOnClock };

/** "Draft a player" is a plain INSERT into draft_pick. Turn order and roles are checked here; uniqueness by SQL. */
function draftPickPolicy(c: PolicyCtx): true | string {
  if (c.op === "u") return "picks are not edited";
  if (c.op === "d") {
    // undo: the commissioner takes back the LAST pick of a draft that is not over; the hook gives the player back and winds the clock
    const d = c.db.all<Row>(`SELECT * FROM draft WHERE id = ?`, [c.before!.draft_id])[0];
    if (!isCommish(c.principal)) return "only the commissioner can undo a pick";
    if (!d || d.status === "complete" || d.status === "scheduled") return "there is no pick to undo";
    return c.before!.overall === (d.current_pick as number) - 1 ? ok : "only the last pick can be undone";
  }
  const a = c.after!;
  const d = c.db.all<Row>(`SELECT * FROM draft WHERE id = ?`, [a.draft_id])[0];
  if (!d) return "no such draft";
  if (d.status !== "live") return "the draft is not live";
  if (a.overall !== d.current_pick) return `it is pick ${d.current_pick}, not ${a.overall}`;
  const order = JSON.parse(d.order as string) as string[];
  if (teamOnClock(order, a.overall as number) !== a.team_id) return "that team is not on the clock";
  if (!ownTeam(a.team_id, c.principal)) return "not your team";
  if (a.picked_by !== c.principal.userId) return "picked_by must be you";
  if (a.auto) return "clients cannot make autopicks";
  if (a.round !== Math.ceil((a.overall as number) / order.length)) return "wrong round for that pick";
  if (!c.db.all(`SELECT 1 FROM player WHERE id = ?`, [a.player_id]).length) return "no such player";
  return ok;
}

const lineupLocked = (c: PolicyCtx, teamId: unknown, playerId: unknown) => c.db.all(`SELECT 1 FROM lineup_lock WHERE team_id = ? AND player_id = ?`, [teamId as string, playerId as string]).length > 0;

const rosterEntry: TableRules = {
  read: true,
  clientWrites: true,
  // a slot is not a contested resource: one manager's two devices (or the manager and the commissioner) editing the same player's slot
  // at once is not worth a conflict-log entry. The columns a client may change are limited to `slot` by the policy below.
  conflict: "lww",
  policy: (c) => {
    const p = c.principal;
    if (c.op === "i") {
      const a = c.after!;
      if (a.acquired_via !== "free_agent") return "only free-agent adds are made by clients (draft, waivers and trades are the server's)";
      if (!ownTeam(a.team_id, p)) return "not your team";
      if (c.db.all(`SELECT 1 FROM player_waiver WHERE league_id = ? AND player_id = ? AND until > ?`, [a.league_id as string, a.player_id as string, c.now]).length) return "that player is on waivers";
      return ok;
    }
    const b = c.before!;
    if (!ownTeam(b.team_id, p)) return "not your team";
    if (c.op === "d") return lineupLocked(c, b.team_id, b.player_id) ? "that player's game has started" : ok;
    const cols = changed(c);
    if (cols.some((k) => k !== "slot")) return "only the lineup slot can be changed";
    if (lineupLocked(c, b.team_id, b.player_id)) return "that player's game has started";
    return ok;
  },
  onWrite: (c) => {
    const p = c.principal, row = (c.after ?? c.before!) as Row;
    const lg = row.league_id as string, s = settingsOf(c.db, lg);
    // a commissioner moving someone else's lineup leaves a trace (Benchwarmer's lineup_commish transactions)
    if (c.op === "u" && isCommish(p) && teamOf(p) !== row.team_id) apply(c.db, [logTx(lg, `lc:${row.id}:${c.now}`, "lineup_commish", row.team_id as string, row.player_id as string, null, p.userId, c.now)]);
    if (c.op === "u") {
      // the slot must be one this player can fill (the unique index says one player per starting slot)
      const pos = one<{ position: string }>(c.db, `SELECT position FROM player WHERE id = ?`, row.player_id as string)?.position ?? "";
      if (!canPlay(row.slot as string, pos)) throw new Reject("policy", `a ${pos} cannot play ${row.slot}`);
    }
    if (c.op === "i") {
      // Benchwarmer's roster.add: a free agent joins a roster that has room; the activity feed says so
      const n = one<{ n: number }>(c.db, `SELECT count(*) n FROM roster_entry WHERE team_id = ?`, row.team_id as string)!.n;
      if (n > rosterLimit(s)) throw new Reject("policy", "Your roster is full. Choose someone to drop.");
      const pos = one<{ position: string }>(c.db, `SELECT position FROM player WHERE id = ?`, row.player_id as string)?.position ?? "";
      if (!canPlay(row.slot as string, pos)) throw new Reject("policy", `a ${pos} cannot play ${row.slot}`);
      apply(c.db, [logTx(lg, `add:${row.id}:${c.now}`, "add", row.team_id as string, row.player_id as string, null, p.userId, c.now)]);
    }
    if (c.op === "d") {
      // Benchwarmer's roster.drop: the player goes onto waivers (when the league has a waiting period) and the feed says so
      apply(c.db, [...putOnWaivers(s, lg, row.player_id as string, dropWaiverUntil(s.waiver, c.now)), logTx(lg, `drop:${row.id}:${c.now}`, "drop", row.team_id as string, null, row.player_id as string, p.userId, c.now)]);
    }
  },
};

const TRADE_RESPONDER: Record<string, string[]> = { proposed: ["review", "rejected"] };
/** the roster rows of one team in a trade must be the team's own players, going to the other team of the trade */
function tradeItemOk(c: PolicyCtx, t: Row): true | string {
  const a = c.after!;
  const teams = [t.proposer_team_id, t.receiver_team_id];
  if (!teams.includes(a.from_team_id) || !teams.includes(a.to_team_id) || a.from_team_id === a.to_team_id) return "an item moves between the two teams of the trade";
  if (a.player_id !== null) {
    const e = c.db.all<Row>(`SELECT team_id FROM roster_entry WHERE league_id = ? AND player_id = ?`, [t.league_id, a.player_id])[0];
    if (!e || e.team_id !== a.from_team_id) return "that player is not on that team";
  } else if (a.pick_season === null || a.pick_round === null || a.pick_original_team_id === null) return "an item is a player or a pick";
  return ok;
}
const trade: TableRules = {
  read: true,
  clientWrites: true,
  writable: ["id", "league_id", "proposer_team_id", "receiver_team_id", "status", "note", "proposer_drops", "receiver_drops", "counter_of", "proposed_by", "created_at", "expires_at", "responded_at", "review_ends_at", "reason"],
  policy: (c) => {
    const p = c.principal;
    if (c.op === "d") return "trades are never deleted";
    if (c.op === "i") {
      const a = c.after!;
      if (a.status !== "proposed") return "a new trade starts as proposed";
      if (!ownTeam(a.proposer_team_id, p) || a.proposed_by !== p.userId) return "you can only propose from your own team";
      if (a.receiver_team_id === a.proposer_team_id) return "a team cannot trade with itself";
      return ok;
    }
    const b = c.before!, a = c.after!;
    const cols = changed(c);
    if (cols.some((k) => !["status", "reason", "responded_at", "review_ends_at"].includes(k))) return "only the trade's status can change";
    const from = b.status as string, to = a.status as string;
    if (from === "proposed" && to === "canceled") return ownTeam(b.proposer_team_id, p) ? ok : "only the proposer can withdraw a trade";
    if (TRADE_RESPONDER[from]?.includes(to)) return ownTeam(b.receiver_team_id, p) ? ok : "only the receiving team can answer a trade";
    if (from === "review" && to === "vetoed") return isCommish(p) ? ok : "only the commissioner can veto";
    if (from === "review" && to === "completed") return isCommish(p) ? ok : "only the commissioner can approve a trade in review";
    if (from === "completed" && to === "reversed") return isCommish(p) ? ok : "only the commissioner can reverse a trade";
    return `a trade cannot go from ${from} to ${to}`;
  },
  onWrite: tradeHook,
};

/** votes: one per team, id = `${parent}:${teamId}`, own team only */
const vote = (parent: string): TableRules => ({
  read: true,
  clientWrites: true,
  policy: (c) => {
    const a = c.after ?? c.before!;
    if (c.op === "d") return "votes are not deleted";
    if (!ownTeam(a.team_id, c.principal) || teamOf(c.principal) === null) return "you can only vote for your own team";
    if (a.id !== `${a[parent]}:${a.team_id}`) return `a vote's id is ${parent}:team`;
    return ok;
  },
});

export const leagueRules = defineRules(leagueSchema, {
  player: { read: true },
  league: { read: true, clientWrites: true, policy: (c) => (c.op === "u" ? commissioner("change league settings")(c) : "leagues are created and deleted by the server") },
  fantasy_team: {
    read: true, clientWrites: true,
    policy: (c) => {
      if (c.op === "d") return "teams are deleted by the server";
      if (c.op === "i") {
        // Benchwarmer's league.addPlaceholderTeams: the commissioner fills the league before the draft
        const lg = c.db.all<Row>(`SELECT status FROM league WHERE id = ?`, [c.after!.league_id])[0];
        if (!isCommish(c.principal)) return "only the commissioner adds teams";
        return lg?.status === "predraft" ? ok : "teams are added before the draft";
      }
      return !ownTeam(c.before!.id, c.principal) ? "not your team" : changed(c).some((k) => ["waiver_priority", "faab_remaining", "franchise_id", "league_id", "left_at", "left_name", "left_choice", "left_decided_at"].includes(k)) && !isCommish(c.principal) ? "that field is the commissioner's" : ok;
    },
    onWrite: (c) => {
      if (c.op !== "i") return;
      // the new team goes last in the draft order and last in waiver priority: the server's arithmetic, not the client's
      const t = c.after!, lg = t.league_id as string;
      const d = one<Row>(c.db, `SELECT * FROM draft WHERE id = ?`, lg);
      const n = one<{ n: number }>(c.db, `SELECT count(*) n FROM fantasy_team WHERE league_id = ?`, lg)!.n;
      apply(c.db, [stmt(`UPDATE fantasy_team SET waiver_priority = ? WHERE id = ?`, n, t.id as string), ...(d && d.status === "scheduled" ? [stmt(`UPDATE draft SET "order" = ? WHERE id = ?`, JSON.stringify([...(JSON.parse(d.order as string) as string[]), t.id]), lg)] : [])]);
    },
  },
  league_member: {
    read: true, clientWrites: true,
    policy: (c) => (c.op !== "u" ? "members join and leave through the server" : isCommish(c.principal) ? ok : c.before!.user_id === c.principal.userId && changed(c).every((k) => k === "game_alerts") ? ok : "only the commissioner changes memberships"),
  },
  draft: { read: true, clientWrites: true, writable: ["status", "scheduled_at", "order", "order_method", "lottery_at", "rounds", "pick_seconds"], policy: (c) => draftPolicy(c, isCommish(c.principal), changed(c)), onWrite: draftHook },
  draft_pick: { read: true, clientWrites: true, policy: draftPickPolicy, onWrite: pickHook },
  draft_queue: { read: teamPrivate, clientWrites: true, policy: (c) => (ownTeam((c.after ?? c.before!).team_id, c.principal) ? ok : "not your team") },
  roster_entry: rosterEntry,
  lineup_plan: { read: teamPrivate, clientWrites: true, policy: (c) => (ownTeam((c.after ?? c.before!).team_id, c.principal) ? ok : "not your team") },
  lineup_lock: { read: teamPrivate },
  matchup: { read: true },
  team_period_stat: { read: true },
  transaction: { read: true },
  player_waiver: { read: true },
  waiver_claim: {
    // a pending claim is its team's secret; once the server decided it, the result is public (Benchwarmer's waivers.claims query)
    read: (p) => (isCommish(p) ? all : or(ne("status", "pending"), eq("team_id", teamOf(p) ?? "-"))), clientWrites: true,
    policy: (c) => {
      const row = c.after ?? c.before!;
      if (!ownTeam(row.team_id, c.principal)) return "not your team";
      if (c.op === "i") {
        if (row.status !== "pending") return "a new claim is pending";
        const lg = row.league_id as string, s = settingsOf(c.db, lg);
        if (c.db.all(`SELECT 1 FROM roster_entry WHERE league_id = ? AND player_id = ?`, [lg, row.add_player_id]).length) return "that player is on a roster";
        if (!c.db.all(`SELECT 1 FROM player WHERE id = ?`, [row.add_player_id]).length) return "no such player";
        if (row.drop_player_id && !c.db.all(`SELECT 1 FROM roster_entry WHERE team_id = ? AND player_id = ?`, [row.team_id, row.drop_player_id]).length) return "the player to drop is not on your team";
        const team = c.db.all<Row>(`SELECT faab_remaining FROM fantasy_team WHERE id = ?`, [row.team_id])[0];
        if (s.waiver.type === "faab" ? !(Number.isInteger(row.bid) && (row.bid as number) >= 0 && (row.bid as number) <= (team?.faab_remaining as number)) : row.bid !== 0) return s.waiver.type === "faab" ? "bid a whole number of dollars you have left" : "this league has no bids";
        return ok;
      }
      if (c.before!.status !== "pending") return "that claim was already decided";
      return c.op === "d" || changed(c).every((k) => ["bid", "rank", "drop_player_id", "status"].includes(k)) && (c.after!.status === "pending" || c.after!.status === "canceled") ? ok : "claims can only be edited or canceled";
    },
  },
  trade,
  trade_item: {
    read: true, clientWrites: true,
    policy: (c) => {
      if (c.op !== "i") return "trade items are fixed once proposed";
      const t = c.db.all<Row>(`SELECT * FROM trade WHERE id = ?`, [c.after!.trade_id as string])[0];
      if (!t || t.status !== "proposed") return "items can only be added to a proposed trade";
      if (!ownTeam(t.proposer_team_id, c.principal)) return "only the proposer adds items";
      return tradeItemOk(c, t);
    },
  },
  trade_vote: {
    ...vote("trade_id"),
    policy: (c) => {
      const v = vote("trade_id").policy!(c);
      if (v !== ok) return v;
      const t = c.db.all<Row>(`SELECT * FROM trade WHERE id = ?`, [(c.after ?? c.before!).trade_id])[0];
      if (!t || t.status !== "review") return "a trade can be vetoed while it is in review";
      return t.proposer_team_id === (c.after ?? c.before!).team_id || t.receiver_team_id === (c.after ?? c.before!).team_id ? "the two teams of a trade do not vote on it" : ok;
    },
    onWrite: tradeVoteHook,
  },
  pick_owner: { read: true },
  change_request: {
    read: true, clientWrites: true,
    policy: (c) => {
      if (c.op === "d") return "requests are never deleted";
      if (c.op === "i") return c.after!.by_user_id === c.principal.userId && c.after!.status === "open" ? ok : "you file requests as yourself";
      return isCommish(c.principal) || (c.before!.by_user_id === c.principal.userId && c.after!.status === "withdrawn") ? ok : "only the commissioner resolves a request";
    },
  },
  change_request_vote: vote("request_id"),
  proposal: {
    read: true, clientWrites: true,
    policy: (c) => {
      if (c.op === "i") return c.after!.by_user_id === c.principal.userId && c.after!.status === "open" ? ok : "you propose as yourself";
      if (c.op !== "u") return "proposals are never deleted";
      const b = c.before!, a = c.after!;
      // whoever proposed it may withdraw it while it is open; only the commissioner decides, and only a tie
      if (b.by_user_id === c.principal.userId && b.status === "open" && a.status === "withdrawn" && changed(c).every((k) => ["status", "resolved_at"].includes(k))) return ok;
      if (!isCommish(c.principal)) return "only the commissioner resolves a proposal";
      if (b.status === "open" && a.status === "withdrawn") return ok;
      return b.status === "tied" && (a.status === "passed" || a.status === "failed") ? ok : "only a tied proposal is decided by the commissioner";
    },
  },
  proposal_vote: vote("proposal_id"),
  opponent_rank: { read: true },
  week_recap: { read: true },
  redzone_screen: { read: (p) => eq("user_id", p.userId), clientWrites: true, policy: (c) => ((c.after ?? c.before!).user_id === c.principal.userId ? ok : "not your screen") },
  card: {
    read: true, clientWrites: true,
    // Benchwarmer's cards.discard: a manager throws away a card from their own hand; dealing, the block and playing are the server's
    policy: (c) => (c.op !== "u" ? "cards are dealt by the server" : !ownTeam(c.before!.team_id, c.principal) ? "not your card" : c.before!.status === "hand" && c.after!.status === "discarded" && changed(c).length === 1 ? ok : "a card can only be discarded from your hand"),
  },
  card_play: {
    // private until the server reveals it at kickoff: your team's (and the commissioner's) view, or any revealed play
    read: (p) => (isCommish(p) ? all : or(eq("team_id", teamOf(p) ?? "-"), { f: "revealed_at", op: "!=", v: null })),
    clientWrites: true,
    policy: (c) => {
      const row = c.after ?? c.before!;
      if (!ownTeam(row.team_id, c.principal)) return "not your team";
      if (c.op === "u") return "a card play is replaced, not edited";
      if (c.op === "d" && row.revealed_at !== null) return "a revealed play cannot be taken back";
      if (c.op === "i" && row.revealed_at !== null) return "only the server reveals a play";
      return ok;
    },
  },
  card_signal: { read: true },
  card_bid: {
    read: teamPrivate, clientWrites: true,
    policy: (c) => {
      const row = c.after ?? c.before!;
      if (!ownTeam(row.team_id, c.principal)) return "not your team";
      if (c.op === "d") return c.before!.status === "pending" ? ok : "that bid was already decided";
      if (c.op === "u" && c.before!.status !== "pending") return "that bid was already decided";
      if (row.status !== "pending") return "a bid is pending until the server decides it";
      const card = c.db.all<Row>(`SELECT status FROM card WHERE id = ?`, [row.card_id])[0];
      if (card?.status !== "block") return "that card is not on the block";
      const faab = settingsOf(c.db, row.league_id as string).waiver.type === "faab";
      const left = c.db.all<Row>(`SELECT faab_remaining f FROM fantasy_team WHERE id = ?`, [row.team_id])[0]?.f as number;
      return faab ? (Number.isInteger(row.bid) && (row.bid as number) >= 0 && (row.bid as number) <= left ? ok : "bid a whole number of dollars you have left") : row.bid === 0 ? ok : "this league has no bids";
    },
  },
  // league_secret, league_invite, lore_season, lore_note: no read rule = server-only, never synced
}, { adminRoles: ["commissioner"] });
