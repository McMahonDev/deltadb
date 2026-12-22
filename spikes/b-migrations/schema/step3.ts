// A slice of Benchwarmer, expressed for SQLite (the real schema is Postgres: enums, jsonb and timestamps change shape, see ADOPTION.md).
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";

export const SLOTS = ["QB", "RB", "WR", "TE", "FLEX", "BN", "IR"] as const;

/** Reference data (written by ingest only). */
export const player = sqliteTable("player", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  positions: text("positions", { mode: "json" }).$type<string[]>().notNull(),
  proTeamId: text("pro_team_id"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  adp: integer("adp"),
}, (t) => [check("adp_nonneg", sql`${t.adp} IS NULL OR ${t.adp} >= 0`), index("player_pro_team").on(t.proTeamId)]);

export const fantasyTeam = sqliteTable("fantasy_team", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull(),
  name: text("name").notNull(),
  abbr: text("abbr").notNull(),
  waiverPriority: integer("waiver_priority").notNull(),
  faabRemaining: integer("faab_remaining").notNull().default(100),
}, (t) => [index("fantasy_team_league").on(t.leagueId), check("faab_nonneg", sql`${t.faabRemaining} >= 0`)]);

export const leagueMember = sqliteTable("league_member", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull(),
  userId: text("user_id").notNull(),
  role: text("role", { enum: ["commissioner", "manager", "co_manager"] }).notNull(),
  teamId: text("team_id").references(() => fantasyTeam.id, { onDelete: "set null" }),
}, (t) => [unique().on(t.leagueId, t.userId)]);

export const draft = sqliteTable("draft", {
  id: text("id").primaryKey(), // = leagueId
  leagueId: text("league_id").notNull(),
  status: text("status", { enum: ["scheduled", "live", "paused", "complete"] }).notNull(),
  rounds: integer("rounds").notNull(),
  currentPick: integer("current_pick").notNull(),
  order: text("order", { mode: "json" }).$type<string[]>().notNull(),
});

export const draftPick = sqliteTable("draft_pick", {
  id: text("id").primaryKey(), // `${draftId}:${overall}`
  draftId: text("draft_id").notNull().references(() => draft.id, { onDelete: "cascade" }),
  leagueId: text("league_id").notNull(),
  overall: integer("overall").notNull(),
  round: integer("round").notNull(),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  playerId: text("player_id").notNull(),
  pickedBy: text("picked_by"),
  pickedAt: integer("picked_at").notNull(),
}, (t) => [unique().on(t.draftId, t.overall), unique().on(t.draftId, t.playerId)]);

export const rosterEntry = sqliteTable("roster_entry", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull(),
  teamId: text("team_id").notNull().references(() => fantasyTeam.id, { onDelete: "cascade" }),
  playerId: text("player_id").notNull(),
  slot: text("slot", { enum: SLOTS }).notNull(),
  acquiredVia: text("acquired_via").notNull(),
  acquiredAt: integer("acquired_at").notNull(),
  note: text("note"),
}, (t) => [unique().on(t.leagueId, t.playerId), index("roster_entry_team").on(t.teamId), check("slot_check", sql`${t.slot} IN ('QB','RB','WR','TE','FLEX','BN','IR')`)]);

export const lineupLock = sqliteTable("lineup_lock", {
  id: text("id").primaryKey(),
  leagueId: text("league_id").notNull(),
  teamId: text("team_id").notNull(),
  playerId: text("player_id").notNull(),
  period: integer("period").notNull(),
  slot: text("slot").notNull(),
});
