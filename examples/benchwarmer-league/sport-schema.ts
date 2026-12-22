/**
 * The per-sport REFERENCE scope: one Durable Object per sport (nfl, nhl), read-only for every signed-in user, written only by the ingest
 * Worker. Benchwarmer's packages/db/src/schema/sports.ts, narrowed to what the app's screens read (queries.ts: player, game, stats).
 *
 *   - Two decisions from the user (phase 1b): LIVE SOCKET scopes (under about 1,000 concurrent users per sport, so no R2/CDN snapshot and
 *     no HTTP delta feed), and NARROW per-game shapes: a device holds the week it looks at, not the season.
 *   - A shape is a predicate over the rows of ONE table. Zero's `stats.week` is a join (stat lines whose game is in a period), which a
 *     shape cannot say, so `season_id` and `period` are written onto every stat line, projection and play by the ingest Worker.
 *   - A stat line's key is `${player}:${game}` and a projection's `${player}:${season}:${period}:${source}`: v1 needs one text primary key.
 *   - `game_play.tail`: Zero's "each game's newest 12 plays" is an ORDER BY + LIMIT per game, which a shape cannot say either: the
 *     ingest Worker flags the newest few plays of each game and the shape is `tail = 1`.
 */
import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

const ts = (name: string) => integer(name, { mode: "timestamp_ms" });
const bool = (name: string) => integer(name, { mode: "boolean" });
const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>();

export type StatLine = Record<string, number>;

export const season = sqliteTable("season", {
  id: text("id").primaryKey(), // `${sport}-${year}`
  sport: text("sport").notNull(),
  year: integer("year").notNull(),
  startsAt: ts("starts_at").notNull(),
  regularPeriods: integer("regular_periods").notNull(),
  currentPeriod: integer("current_period").notNull().default(1),
});

export const proTeam = sqliteTable("pro_team", {
  id: text("id").primaryKey(), // `${sport}-${abbr}`
  sport: text("sport").notNull(),
  abbr: text("abbr").notNull(),
  name: text("name").notNull(),
  location: text("location").notNull(),
  logoUrl: text("logo_url"),
  color: text("color"),
});

/** The whole player (a league's slim `player` copies id, name, position, team and ADP from here). */
export const player = sqliteTable("player", {
  id: text("id").primaryKey(),
  sport: text("sport").notNull(),
  name: text("name").notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  positions: json<string[]>("positions").notNull(),
  proTeamId: text("pro_team_id").references(() => proTeam.id),
  active: bool("active").notNull().default(true),
  injuryStatus: text("injury_status"),
  injuryNote: text("injury_note"),
  depthOrder: integer("depth_order"),
  jersey: text("jersey"),
  rookieYear: integer("rookie_year"),
  headshotUrl: text("headshot_url"),
  adp: real("adp"),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [index("player_sport_active_idx").on(t.sport, t.active), index("player_pro_team_idx").on(t.proTeamId)]);

export const game = sqliteTable("game", {
  id: text("id").primaryKey(),
  sport: text("sport").notNull(),
  seasonId: text("season_id").notNull().references(() => season.id),
  period: integer("period").notNull(),
  kickoffAt: ts("kickoff_at").notNull(),
  homeTeamId: text("home_team_id").notNull().references(() => proTeam.id),
  awayTeamId: text("away_team_id").notNull().references(() => proTeam.id),
  status: text("status").notNull().default("scheduled"), // scheduled | live | final
  clock: text("clock"),
  quarter: integer("quarter"),
  statusDetail: text("status_detail"),
  homeScore: integer("home_score").notNull().default(0),
  awayScore: integer("away_score").notNull().default(0),
  homeWinProb: real("home_win_prob"),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [index("game_season_period_idx").on(t.seasonId, t.period), index("game_status_idx").on(t.status)]);

export const playerGameStat = sqliteTable("player_game_stat", {
  id: text("id").primaryKey(), // `${playerId}:${gameId}`
  playerId: text("player_id").notNull().references(() => player.id, { onDelete: "cascade" }),
  gameId: text("game_id").notNull().references(() => game.id, { onDelete: "cascade" }),
  /** denormalised from the game, so a week of stat lines is one predicate */
  seasonId: text("season_id").notNull(),
  period: integer("period").notNull(),
  stats: json<StatLine>("stats").notNull(),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [index("pgs_player_idx").on(t.playerId), index("pgs_game_idx").on(t.gameId), index("pgs_season_period_idx").on(t.seasonId, t.period)]);

export const projection = sqliteTable("projection", {
  id: text("id").primaryKey(), // `${playerId}:${seasonId}:${period}:${source}`
  playerId: text("player_id").notNull().references(() => player.id, { onDelete: "cascade" }),
  seasonId: text("season_id").notNull().references(() => season.id),
  period: integer("period").notNull(),
  source: text("source").notNull(),
  stats: json<StatLine>("stats").notNull(),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [index("projection_season_period_idx").on(t.seasonId, t.period), index("projection_player_idx").on(t.playerId)]);

export const gamePlay = sqliteTable("game_play", {
  id: text("id").primaryKey(), // `${gameId}:${seq}`
  gameId: text("game_id").notNull().references(() => game.id, { onDelete: "cascade" }),
  seasonId: text("season_id").notNull(),
  period: integer("period").notNull(),
  seq: integer("seq").notNull(),
  at: ts("at").notNull(),
  kind: text("kind").notNull(),
  text: text("text").notNull(),
  playerId: text("player_id"),
  /** 1 for the newest few plays of the game (flagged by the ingest Worker): the Games page's mini field */
  tail: integer("tail").notNull().default(0),
}, (t) => [index("game_play_game_idx").on(t.gameId, t.seq), index("game_play_season_period_idx").on(t.seasonId, t.period)]);

export const sportTables = { season, proTeam, player, game, playerGameStat, projection, gamePlay };
