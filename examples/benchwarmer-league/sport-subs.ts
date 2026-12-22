/**
 * Which slices of a sport's reference scope a screen holds. NARROW on purpose: a season is ~100,000 rows, a week is ~1,500. A shape is a
 * predicate over one table's own columns, so the ingest Worker writes `season_id` and `period` onto stat lines, projections and plays
 * (sport-schema.ts); the device asks for the week it is looking at and lets go of it when the screen closes.
 */
import { and, eq, or, shape } from "../../src/schema/index.ts";
import type { Sub } from "../../src/core/protocol.ts";
import { game, gamePlay, player, playerGameStat, proTeam, projection, season } from "./sport-schema.ts";

/** always: the season and the pro teams (tiny) */
export const sportBasics = (): Sub[] => [shape(season).named("seasons").toSub(), shape(proTeam).named("pro-teams").toSub()];
/** the draftable / addable pool: a sport's active players (~900 rows), as the player queries of the free-agent and draft screens */
export const playerPool = (sport: string): Sub[] => [shape(player).where(and(eq(player.sport, sport), eq(player.active, 1))).named(`pool:${sport}`).toSub()];
/** a week's games with their kickoff times: the scoreboard strip and the lineup locks */
export const weekGames = (seasonId: string, period: number): Sub[] => [shape(game).where(and(eq(game.seasonId, seasonId), eq(game.period, period))).named(`games:${period}`).toSub()];
/** every player's stat line for the week (live scoring) */
export const weekStats = (seasonId: string, period: number): Sub[] => [shape(playerGameStat).where(and(eq(playerGameStat.seasonId, seasonId), eq(playerGameStat.period, period))).named(`stats:${period}`).toSub()];
export const weekProjections = (seasonId: string, period: number): Sub[] => [shape(projection).where(and(eq(projection.seasonId, seasonId), eq(projection.period, period))).named(`proj:${period}`).toSub()];
/** the newest few plays of each of the week's games (the Games page): the ingest Worker flags them (`tail`), a shape cannot say "newest 12 per game" */
export const gameTails = (seasonId: string, period: number): Sub[] => [shape(gamePlay).where(and(eq(gamePlay.seasonId, seasonId), eq(gamePlay.period, period), eq(gamePlay.tail, 1))).named(`tails:${period}`).toSub()];
/** one game, every play (the game page) */
export const gameDetail = (gameId: string): Sub[] => [shape(game).where(eq(game.id, gameId)).named(`game:${gameId}`).toSub(), shape(gamePlay).where(eq(gamePlay.gameId, gameId)).named(`plays:${gameId}`).toSub(), shape(playerGameStat).where(eq(playerGameStat.gameId, gameId)).named(`box:${gameId}`).toSub()];
/** the player sheet: one player's season (stat lines and projections) and his pro team's schedule */
export const playerSheet = (playerId: string, proTeamId: string, seasonId: string): Sub[] => [
  shape(playerGameStat).where(and(eq(playerGameStat.playerId, playerId), eq(playerGameStat.seasonId, seasonId))).named(`stats-of:${playerId}`).toSub(),
  shape(projection).where(and(eq(projection.playerId, playerId), eq(projection.seasonId, seasonId))).named(`proj-of:${playerId}`).toSub(),
  shape(game).where(and(eq(game.seasonId, seasonId), or(eq(game.homeTeamId, proTeamId), eq(game.awayTeamId, proTeamId)))).named(`schedule:${proTeamId}`).toSub(),
];
