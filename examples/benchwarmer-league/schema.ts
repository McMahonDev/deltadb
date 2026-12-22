/**
 * Benchwarmer's league tables (packages/db/src/schema/league.ts: 36 Postgres tables) ported to Drizzle sqlite-core: the proving
 * ground for deltadb. The port is mechanical, with these deliberate differences (each is a rule an app follows when it moves):
 *   - pgEnum -> text + CHECK; jsonb -> text (JSON mode); timestamp -> integer ms; boolean -> integer (0/1); real stays real.
 *   - Ids are client-generated text (they already were), the single primary key deltadb v1 needs.
 *   - A scope is ONE league (one Durable Object): the 32 league tables live here. The 4 user tables (notification, push_subscription,
 *     user_layout, user_visit) belong to the user scope: see user-schema.ts. Foreign keys to `user` and `season` are dropped: those
 *     rows live in other scopes (a FK cannot cross two databases); the column stays as a plain text id.
 *   - `league.invite_token` (kept out of Zero by an allowlist) moves to `league_secret`: deltadb v1 syncs whole rows, so a hidden
 *     column becomes a table nobody can subscribe to (no read rule).
 *   - `player` is added: the sports reference data a league needs to draft (Benchwarmer keeps it in sports.ts; Q3 of the design asks
 *     whether it should be a live scope at all, see DESIGN.md).
 */
import { sql } from "drizzle-orm";
import { check, index, integer, real, sqliteTable, text, unique, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { CardEffect, CatTotalsRow, LeagueSettings, LineupSnapshot, SettingChange } from "./types.ts";

const ts = (name: string) => integer(name, { mode: "timestamp_ms" });
const bool = (name: string) => integer(name, { mode: "boolean" });
const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>();
const now = sql`(unixepoch() * 1000)`;
const oneOf = (col: { name: string }, vals: string[]) => sql.raw(`"${col.name}" IN (${vals.map((v) => `'${v}'`).join(", ")})`);

export const LEAGUE_STATUS = ["predraft", "drafting", "inseason", "playoffs", "complete"] as const;
export const LEAGUE_ROLE = ["commissioner", "manager", "co_manager"] as const;
export const DRAFT_STATUS = ["scheduled", "live", "paused", "complete"] as const;
export const DRAFT_TYPE = ["snake", "offline"] as const;
export const CLAIM_STATUS = ["pending", "won", "lost", "failed", "canceled"] as const;
export const TRADE_STATUS = ["proposed", "review", "completed", "rejected", "canceled", "countered", "vetoed", "expired", "failed", "reversed"] as const;
export const REQUEST_STATUS = ["open", "passed", "failed", "tied", "applied", "withdrawn"] as const;
export const PROPOSAL_KIND = ["rule", "poll"] as const;
export const PROPOSAL_STATUS = ["open", "passed", "failed", "tied", "withdrawn"] as const;

// ---- reference data -------------------------------------------------------------------------------------------------------
/**
 * The SLIM player: only what this league's own server rules need (position for lineup rules, ADP for the draft clock's autopick,
 * the pro team for display). Everything else about a player (injury, headshot, stats, projections, games) is in the per-sport
 * reference scope (sport-schema.ts), which a league's hub cannot read: a Durable Object has no synchronous access to another one.
 * The ingest Worker keeps this table current: a league is created with a copy and receives changes by `ingestRows`.
 */
export const player = sqliteTable("player", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  position: text("position").notNull(),
  proTeamId: text("pro_team_id").notNull(),
  active: bool("active").notNull().default(true),
  /** average draft position: what the draft room sorts by and the clock's autopick takes (the sport scope has the rest of the player) */
  adp: real("adp"),
});

// ---- league --------------------------------------------------------------------------------------------------------------
export const league = sqliteTable("league", {
  id: text("id").primaryKey(),
  sport: text("sport").notNull(),
  seasonId: text("season_id").notNull(),
  name: text("name").notNull(),
  settings: json<LeagueSettings>("settings").notNull(),
  /** Same across seasons of one league (keeper/dynasty history). */
  lineageId: text("lineage_id").notNull(),
  status: text("status").notNull().default("predraft"),
  importSource: json<{ provider: "sleeper" | "espn"; externalId: string; importedAt: number }>("import_source"),
  startPeriod: integer("start_period").notNull().default(1),
  createdBy: text("created_by"),
  championTeamId: text("champion_team_id"),
  rescoreRequestedAt: ts("rescore_requested_at"),
  ballotClosesAt: ts("ballot_closes_at"),
  passSource: text("pass_source"),
  passAt: ts("pass_at"),
  passRequestedAt: ts("pass_requested_at"),
  createdAt: ts("created_at").notNull().default(now),
  updatedAt: ts("updated_at").notNull().default(now),
}, (t) => [index("league_lineage_idx").on(t.lineageId), check("league_status_ck", oneOf(t.status, [...LEAGUE_STATUS]))]);

/** /join/<token>: server-only (no read rule). Was `league.invite_token`. */
export const leagueSecret = sqliteTable("league_secret", {
  id: text("id").primaryKey(), // = league id
  inviteToken: text("invite_token").notNull().unique(),
});

export const fantasyTeam = sqliteTable("fantasy_team", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  abbr: text("abbr").notNull(),
  logoUrl: text("logo_url"),
  color: text("color"),
  importedOwner: text("imported_owner"),
  importExternalId: text("import_external_id"),
  waiverPriority: integer("waiver_priority").notNull(),
  faabRemaining: integer("faab_remaining").notNull().default(100),
  autodraft: bool("autodraft").notNull().default(false),
  autoLineup: bool("auto_lineup").notNull().default(false),
  franchiseId: text("franchise_id").notNull(),
  leftAt: ts("left_at"),
  leftName: text("left_name"),
  leftChoice: text("left_choice").$type<"keep" | "release">(),
  leftDecidedAt: ts("left_decided_at"),
  createdAt: ts("created_at").notNull().default(now),
}, (t) => [index("fantasy_team_league_idx").on(t.leagueId)]);

export const leagueMember = sqliteTable("league_member", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  role: text("role").notNull(),
  teamId: text("team_id").references(() => fantasyTeam.id, { onDelete: "set null" }),
  duesPaid: bool("dues_paid").notNull().default(false),
  nextDuesPaid: bool("next_dues_paid").notNull().default(false),
  gameAlerts: bool("game_alerts").notNull().default(true),
  joinedAt: ts("joined_at").notNull().default(now),
}, (t) => [unique("league_member_league_user").on(t.leagueId, t.userId), index("league_member_user_idx").on(t.userId), check("league_member_role_ck", oneOf(t.role, [...LEAGUE_ROLE]))]);

/** Invites the commissioner emailed. Server-only: the addresses are private. */
export const leagueInvite = sqliteTable("league_invite", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  invitedBy: text("invited_by").notNull(),
  sentAt: ts("sent_at").notNull().default(now),
  acceptedAt: ts("accepted_at"),
}, (t) => [unique("league_invite_league_email").on(t.leagueId, t.email)]);

// ---- draft ---------------------------------------------------------------------------------------------------------------
/** One draft per league season; id = leagueId. */
export const draft = sqliteTable("draft", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  status: text("status").notNull(),
  rounds: integer("rounds").notNull(),
  pickSeconds: integer("pick_seconds").notNull(),
  /** Team ids in first-round order. */
  order: json<string[]>("order").notNull(),
  /** Overall pick number on the clock (1-based). */
  currentPick: integer("current_pick").notNull(),
  pickDeadlineAt: ts("pick_deadline_at"),
  pausedRemainingMs: integer("paused_remaining_ms"),
  startedAt: ts("started_at"),
  completedAt: ts("completed_at"),
  scheduledAt: ts("scheduled_at"),
  orderMethod: text("order_method").notNull().default("manual"),
  lotteryAt: ts("lottery_at"),
}, (t) => [check("draft_status_ck", oneOf(t.status, [...DRAFT_STATUS])), check("draft_type_ck", oneOf(t.type, [...DRAFT_TYPE]))]);

export const draftPick = sqliteTable("draft_pick", {
  id: text("id").primaryKey(), // `${draftId}:${overall}`
  draftId: text("draft_id").notNull().references(() => draft.id, { onDelete: "cascade" }),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  overall: integer("overall").notNull(),
  round: integer("round").notNull(),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  playerId: text("player_id").notNull(),
  cardKind: text("card_kind"),
  pickedBy: text("picked_by"), // user id; null = autopick
  auto: bool("auto").notNull(),
  pickedAt: ts("picked_at").notNull(),
}, (t) => [unique("draft_pick_draft_overall").on(t.draftId, t.overall), unique("draft_pick_draft_player").on(t.draftId, t.playerId), index("draft_pick_league_idx").on(t.leagueId)]);

export const draftQueue = sqliteTable("draft_queue", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  playerId: text("player_id").notNull(),
  rank: integer("rank").notNull(),
}, (t) => [unique("draft_queue_team_player").on(t.teamId, t.playerId), index("draft_queue_league_idx").on(t.leagueId)]);

// ---- rosters, matchups, activity -----------------------------------------------------------------------------------------------
/** Current roster. `slot` is a starting slot id (QB, RB1, FLEX...), BN or IR. UNIQUE(league, player): one owner per player. */
export const rosterEntry = sqliteTable("roster_entry", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  playerId: text("player_id").notNull(),
  slot: text("slot").notNull(),
  acquiredVia: text("acquired_via").notNull(), // draft | free_agent | waiver | trade
  acquiredAt: ts("acquired_at").notNull(),
}, (t) => [
  unique("roster_entry_league_player").on(t.leagueId, t.playerId),
  index("roster_entry_team_idx").on(t.teamId),
  // one player per starting slot: a swap is three updates in an order whose every state is legal (B to the bench, A to B's slot, B to A's)
  uniqueIndex("roster_entry_team_slot").on(t.teamId, t.slot).where(sql`${t.slot} NOT IN ('BN', 'IR')`),
]);

export const lineupPlan = sqliteTable("lineup_plan", {
  id: text("id").primaryKey(), // `${teamId}:${day}`
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  day: text("day").notNull(),
  slots: json<Record<string, string>>("slots").notNull(),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [index("lineup_plan_league_idx").on(t.leagueId), index("lineup_plan_team_idx").on(t.teamId)]);

export const lineupLock = sqliteTable("lineup_lock", {
  id: text("id").primaryKey(), // `${teamId}:${gameId}:${playerId}`
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  playerId: text("player_id").notNull(),
  gameId: text("game_id").notNull(),
  period: integer("period").notNull(),
  slot: text("slot").notNull(),
  lockedAt: ts("locked_at").notNull(),
}, (t) => [index("lineup_lock_league_period_idx").on(t.leagueId, t.period)]);

export const matchup = sqliteTable("matchup", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  period: integer("period").notNull(),
  homeTeamId: text("home_team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  awayTeamId: text("away_team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  homePoints: real("home_points"),
  awayPoints: real("away_points"),
  homeLineup: json<LineupSnapshot>("home_lineup"),
  awayLineup: json<LineupSnapshot>("away_lineup"),
  homeBench: json<LineupSnapshot>("home_bench"),
  awayBench: json<LineupSnapshot>("away_bench"),
  homeCards: json<CardEffect[]>("home_cards"),
  awayCards: json<CardEffect[]>("away_cards"),
  homeCats: json<CatTotalsRow>("home_cats"),
  awayCats: json<CatTotalsRow>("away_cats"),
  final: bool("final").notNull(),
  kind: text("kind").notNull().default("regular"),
  round: integer("round"),
  homeSeed: integer("home_seed"),
  awaySeed: integer("away_seed"),
}, (t) => [index("matchup_league_period_idx").on(t.leagueId, t.period)]);

export const teamPeriodStat = sqliteTable("team_period_stat", {
  id: text("id").primaryKey(), // `${teamId}:${period}`
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  period: integer("period").notNull(),
  totals: json<CatTotalsRow>("totals").notNull(),
  games: json<Record<string, number>>("games").notNull(),
  final: bool("final").notNull(),
  updatedAt: ts("updated_at").notNull().default(now),
}, (t) => [index("team_period_stat_league_period_idx").on(t.leagueId, t.period)]);

export const transaction = sqliteTable("transaction", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").references(() => fantasyTeam.id, { onDelete: "set null" }),
  kind: text("kind").notNull(), // draft_complete | add | drop | add_drop | lineup_commish ...
  addPlayerId: text("add_player_id"),
  dropPlayerId: text("drop_player_id"),
  byUserId: text("by_user_id"),
  at: ts("at").notNull(),
}, (t) => [index("transaction_league_at_idx").on(t.leagueId, t.at)]);

// ---- waivers ---------------------------------------------------------------------------------------------------------------
export const playerWaiver = sqliteTable("player_waiver", {
  id: text("id").primaryKey(), // `${leagueId}:${playerId}`
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  playerId: text("player_id").notNull(),
  until: ts("until").notNull(),
}, (t) => [index("player_waiver_league_idx").on(t.leagueId)]);

export const waiverClaim = sqliteTable("waiver_claim", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  addPlayerId: text("add_player_id").notNull(),
  dropPlayerId: text("drop_player_id"),
  bid: integer("bid").notNull(),
  rank: integer("rank").notNull(),
  status: text("status").notNull(),
  reason: text("reason"),
  createdAt: ts("created_at").notNull(),
  processedAt: ts("processed_at"),
}, (t) => [index("waiver_claim_league_status_idx").on(t.leagueId, t.status), index("waiver_claim_team_idx").on(t.teamId), check("waiver_claim_status_ck", oneOf(t.status, [...CLAIM_STATUS]))]);

// ---- trades ----------------------------------------------------------------------------------------------------------------
export const trade = sqliteTable("trade", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  proposerTeamId: text("proposer_team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  receiverTeamId: text("receiver_team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  status: text("status").notNull(),
  note: text("note"),
  proposerDrops: json<string[]>("proposer_drops").notNull(),
  receiverDrops: json<string[]>("receiver_drops").notNull(),
  counterOf: text("counter_of"),
  proposedBy: text("proposed_by").notNull(),
  createdAt: ts("created_at").notNull(),
  expiresAt: ts("expires_at").notNull(),
  respondedAt: ts("responded_at"),
  reviewEndsAt: ts("review_ends_at"),
  completedAt: ts("completed_at"),
  reason: text("reason"),
}, (t) => [index("trade_league_status_idx").on(t.leagueId, t.status), check("trade_status_ck", oneOf(t.status, [...TRADE_STATUS]))]);

export const tradeItem = sqliteTable("trade_item", {
  id: text("id").primaryKey(),
  tradeId: text("trade_id").notNull().references(() => trade.id, { onDelete: "cascade" }),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  fromTeamId: text("from_team_id").notNull(),
  toTeamId: text("to_team_id").notNull(),
  playerId: text("player_id"),
  cardId: text("card_id"),
  pickSeason: integer("pick_season"),
  pickRound: integer("pick_round"),
  pickOriginalTeamId: text("pick_original_team_id"),
}, (t) => [index("trade_item_trade_idx").on(t.tradeId), index("trade_item_league_idx").on(t.leagueId)]);

export const tradeVote = sqliteTable("trade_vote", {
  id: text("id").primaryKey(), // `${tradeId}:${teamId}`
  tradeId: text("trade_id").notNull().references(() => trade.id, { onDelete: "cascade" }),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").notNull(),
  veto: bool("veto").notNull(),
  at: ts("at").notNull(),
}, (t) => [index("trade_vote_trade_idx").on(t.tradeId)]);

export const pickOwner = sqliteTable("pick_owner", {
  id: text("id").primaryKey(), // `${lineageId}:${season}:${round}:${originalTeamId}`
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  season: integer("season").notNull(),
  round: integer("round").notNull(),
  originalTeamId: text("original_team_id").notNull(),
  ownerTeamId: text("owner_team_id").notNull(),
}, (t) => [index("pick_owner_league_idx").on(t.leagueId)]);

// ---- league rule changes and the offseason ballot ------------------------------------------------------------------------------
export const changeRequest = sqliteTable("change_request", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id"),
  byUserId: text("by_user_id").notNull(),
  note: text("note").notNull(),
  status: text("status").notNull(),
  createdAt: ts("created_at").notNull(),
  closesAt: ts("closes_at").notNull(),
  resolvedAt: ts("resolved_at"),
  resolution: text("resolution"),
}, (t) => [index("change_request_league_idx").on(t.leagueId), check("change_request_status_ck", oneOf(t.status, [...REQUEST_STATUS]))]);

export const changeRequestVote = sqliteTable("change_request_vote", {
  id: text("id").primaryKey(), // `${requestId}:${teamId}`
  requestId: text("request_id").notNull().references(() => changeRequest.id, { onDelete: "cascade" }),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").notNull(),
  yes: bool("yes").notNull(),
  note: text("note"),
  at: ts("at").notNull(),
}, (t) => [index("change_request_vote_request_idx").on(t.requestId)]);

export const proposal = sqliteTable("proposal", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id"),
  byUserId: text("by_user_id").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  note: text("note"),
  changes: json<SettingChange[]>("changes"),
  options: json<string[]>("options"),
  status: text("status").notNull(),
  winner: integer("winner"),
  createdAt: ts("created_at").notNull(),
  resolvedAt: ts("resolved_at"),
}, (t) => [index("proposal_league_idx").on(t.leagueId), check("proposal_kind_ck", oneOf(t.kind, [...PROPOSAL_KIND])), check("proposal_status_ck", oneOf(t.status, [...PROPOSAL_STATUS]))]);

export const proposalVote = sqliteTable("proposal_vote", {
  id: text("id").primaryKey(), // `${proposalId}:${teamId}`
  proposalId: text("proposal_id").notNull().references(() => proposal.id, { onDelete: "cascade" }),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").notNull(),
  choice: integer("choice").notNull(),
  at: ts("at").notNull(),
}, (t) => [index("proposal_vote_proposal_idx").on(t.proposalId), index("proposal_vote_league_idx").on(t.leagueId)]);

// ---- derived and per-person league data ---------------------------------------------------------------------------------------------
export const opponentRank = sqliteTable("opponent_rank", {
  id: text("id").primaryKey(), // `${leagueId}:${proTeamId}:${position}`
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  proTeamId: text("pro_team_id").notNull(),
  position: text("position").notNull(),
  rank: integer("rank").notNull(),
  avgAllowed: real("avg_allowed").notNull(),
  games: integer("games").notNull(),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [index("opponent_rank_league_idx").on(t.leagueId)]);

export const weekRecap = sqliteTable("week_recap", {
  id: text("id").primaryKey(), // `${leagueId}:${period}`
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  period: integer("period").notNull(),
  data: json<Record<string, unknown>>("data").notNull(),
  createdAt: ts("created_at").notNull(),
  sentAt: ts("sent_at"),
}, (t) => [index("week_recap_league_period_idx").on(t.leagueId, t.period)]);

export const redzoneScreen = sqliteTable("redzone_screen", {
  id: text("id").primaryKey(), // `${leagueId}:${userId}`
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  featuredMatchupId: text("featured_matchup_id"),
  auto: bool("auto").notNull(),
  takeovers: json<{ td: boolean; lead: boolean; big: boolean; turnover: boolean }>("takeovers").notNull(),
  sound: bool("sound").notNull(),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [index("redzone_screen_user_idx").on(t.userId)]);

// ---- league lore (server-read in Benchwarmer: not synced) ----------------------------------------------------------------------------
export const loreSeason = sqliteTable("lore_season", {
  id: text("id").primaryKey(),
  lineageId: text("lineage_id").notNull(),
  year: integer("year").notNull(),
  source: text("source").notNull(),
  depth: text("depth").notNull(),
  teams: json<unknown[]>("teams").notNull(),
  games: json<unknown[]>("games").notNull().default(sql`'[]'`),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().default(now),
  updatedAt: ts("updated_at").notNull().default(now),
}, (t) => [unique("lore_season_lineage_year").on(t.lineageId, t.year)]);

export const loreNote = sqliteTable("lore_note", {
  id: text("id").primaryKey(),
  lineageId: text("lineage_id").notNull(),
  year: integer("year").notNull(),
  kind: text("kind").notNull(),
  text: text("text").notNull(),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().default(now),
  updatedAt: ts("updated_at").notNull().default(now),
}, (t) => [unique("lore_note_lineage_year_kind").on(t.lineageId, t.year, t.kind)]);

// ---- Trick Plays: power-up cards ---------------------------------------------------------------------------------------------------
export const card = sqliteTable("card", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  teamId: text("team_id").references(() => fantasyTeam.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  status: text("status").notNull(),
  source: text("source").notNull(),
  period: integer("period"),
  acquiredAt: ts("acquired_at").notNull(),
}, (t) => [index("card_league_idx").on(t.leagueId), index("card_team_idx").on(t.teamId)]);

export const cardPlay = sqliteTable("card_play", {
  id: text("id").primaryKey(), // `${leagueId}:${period}:${teamId}`
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  period: integer("period").notNull(),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  cardId: text("card_id").notNull(),
  kind: text("kind").notNull(),
  targetPlayerId: text("target_player_id"),
  swapOutPlayerId: text("swap_out_player_id"),
  swapInPlayerId: text("swap_in_player_id"),
  day: text("day"),
  createdAt: ts("created_at").notNull(),
  revealedAt: ts("revealed_at"),
}, (t) => [index("card_play_league_period_idx").on(t.leagueId, t.period)]);

export const cardSignal = sqliteTable("card_signal", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  period: integer("period").notNull(),
  teamId: text("team_id").notNull(),
  at: ts("at").notNull(),
}, (t) => [index("card_signal_league_period_idx").on(t.leagueId, t.period)]);

export const cardBid = sqliteTable("card_bid", {
  id: text("id").primaryKey(), // `${cardId}:${teamId}`
  leagueId: text("league_id").notNull().references(() => league.id, { onDelete: "cascade" }),
  cardId: text("card_id").notNull(),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  bid: integer("bid").notNull(),
  status: text("status").notNull(),
  createdAt: ts("created_at").notNull(),
  processedAt: ts("processed_at"),
}, (t) => [index("card_bid_league_idx").on(t.leagueId), index("card_bid_card_idx").on(t.cardId)]);

// ---- server-only machinery (no read rule: never synced) -------------------------------------------------------------------------------
/** Things the server will do at a time: a draft pick that runs out, a trade review that ends, a waiver run. One row per thing; the hub's alarm is armed for the earliest. */
export const timer = sqliteTable("timer", {
  id: text("id").primaryKey(), // `draft:${leagueId}`, `trade:${tradeId}`, `waivers:${leagueId}`, `ballot:${leagueId}`
  kind: text("kind").notNull(),
  dueAt: ts("due_at").notNull(),
}, (t) => [index("timer_due_idx").on(t.dueAt)]);

/** Effects that belong to ANOTHER scope (a notification lands in each manager's user scope): written in the same commit as their cause, delivered by the alarm. */
export const outbox = sqliteTable("outbox", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull(),
  kind: text("kind").notNull(),
  userIds: json<string[]>("user_ids").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  url: text("url"),
  createdAt: ts("created_at").notNull(),
  deliveredAt: ts("delivered_at"),
}, (t) => [index("outbox_pending_idx").on(t.deliveredAt)]);

export const leagueTables = {
  player, league, leagueSecret, fantasyTeam, leagueMember, leagueInvite, draft, draftPick, draftQueue, rosterEntry, lineupPlan, lineupLock, matchup,
  teamPeriodStat, transaction, playerWaiver, waiverClaim, trade, tradeItem, tradeVote, pickOwner, changeRequest, changeRequestVote, proposal,
  proposalVote, opponentRank, weekRecap, redzoneScreen, loreSeason, loreNote, card, cardPlay, cardSignal, cardBid, timer, outbox,
};
