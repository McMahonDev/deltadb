/**
 * The app's screens, as the slices each one holds. A screen asks for its slices when it opens and releases them when it closes; the scope
 * manager opens a scope (a league, a sport, a user) only when a screen first needs it, and lets it cool when nothing does.
 *
 * Taken from Benchwarmer's `queries.ts` and the pages under apps/web/src/routes/(app)/league/[id]: each page's `useQuery` calls became
 * the shapes below. Where Zero joined (`related`) the device now holds both tables and joins locally (views.ts); where Zero limited or
 * ordered (`limit(400)`), the slice is a predicate instead (a week, a flag the ingest Worker writes).
 */
import type { Sub } from "../../src/core/protocol.ts";
import { eq, shape } from "../../src/schema/index.ts";
import { card, cardBid, cardPlay, cardSignal, changeRequest, changeRequestVote, draft, draftPick, draftQueue, fantasyTeam, league, leagueMember, lineupLock, lineupPlan, matchup, notification, opponentRank, pickOwner, playerWaiver, proposal, proposalVote, rosterEntry, teamPeriodStat, trade, tradeItem, tradeVote, transaction, waiverClaim, weekRecap, player } from "./schema-slices.ts";
import { gameDetail, gameTails, playerPool, playerSheet, sportBasics, weekGames, weekProjections, weekStats } from "./sport-subs.ts";

export interface Needs { league?: Sub[]; sport?: Sub[]; user?: Sub[] }
const s = (t: any, id: string) => shape(t).named(id).toSub();

/** what opening ANY league screen needs: the league, its teams and members, every roster, the slim players */
const base = (): Sub[] => [s(league, "league"), s(fantasyTeam, "teams"), s(leagueMember, "members"), s(rosterEntry, "rosters"), s(player, "players")];

export const screens = {
  /** the league's home: matchups of the week, my roster, the activity feed, waivers, notifications */
  home: (p: { period: number }): Needs => ({ league: [...base(), s(transaction, "activity"), shape(matchup).where(eq(matchup.period, p.period)).named(`matchups:${p.period}`).toSub(), s(weekRecap, "recaps")], user: [s(notification, "inbox")] }),
  /** bench and start: the roster, this week's locks and daily plans, the games (kickoffs) and projections of the week */
  lineup: (p: { seasonId: string; period: number }): Needs => ({
    league: [...base(), s(lineupPlan, "plans"), s(lineupLock, "locks"), s(opponentRank, "opp-ranks"), shape(matchup).where(eq(matchup.period, p.period)).named(`matchups:${p.period}`).toSub()],
    sport: [...sportBasics(), ...weekGames(p.seasonId, p.period), ...weekProjections(p.seasonId, p.period)],
  }),
  /** the draft room: picks, queue, clock, and the rich player pool (injury, ADP) */
  draftRoom: (p: { sport: string }): Needs => ({ league: [...base(), s(draft, "draft"), s(draftPick, "picks"), s(draftQueue, "queue")], sport: [...sportBasics(), ...playerPool(p.sport)] }),
  /** one matchup, live: the week's stat lines, games and the newest plays */
  matchup: (p: { seasonId: string; period: number }): Needs => ({
    league: [...base(), shape(matchup).where(eq(matchup.period, p.period)).named(`matchups:${p.period}`).toSub(), s(cardSignal, "card-signals"), s(cardPlay, "card-plays")],
    sport: [...sportBasics(), ...weekGames(p.seasonId, p.period), ...weekStats(p.seasonId, p.period), ...gameTails(p.seasonId, p.period)],
  }),
  /** trades: offers, items, votes, picks owned */
  trades: (_p?: object): Needs => ({ league: [...base(), s(trade, "trades"), s(tradeItem, "trade-items"), s(tradeVote, "trade-votes"), s(pickOwner, "pick-owners")] }),
  /** players and waivers: the pool, who is on waivers, my claims (and the decided ones) */
  waivers: (p: { sport: string; seasonId: string; period: number }): Needs => ({
    league: [...base(), s(playerWaiver, "waivers"), s(waiverClaim, "claims"), s(transaction, "activity")],
    sport: [...sportBasics(), ...playerPool(p.sport), ...weekProjections(p.seasonId, p.period)],
  }),
  /** standings and playoffs: the whole schedule, the period totals */
  standings: (_p?: object): Needs => ({ league: [...base(), s(matchup, "matchups-all"), s(teamPeriodStat, "period-stats")] }),
  /** rules votes and the offseason ballot */
  votes: (_p?: object): Needs => ({ league: [...base(), s(changeRequest, "requests"), s(changeRequestVote, "request-votes"), s(proposal, "proposals"), s(proposalVote, "proposal-votes")] }),
  /** Trick Plays */
  cards: (_p?: object): Needs => ({ league: [...base(), s(card, "cards"), s(cardPlay, "card-plays"), s(cardSignal, "card-signals"), s(cardBid, "card-bids")] }),
  /** the commissioner's conflict review: every refused write of the league, with who and why */
  conflictReview: (_p?: object): Needs => ({ league: [...base(), { id: "conflicts", table: "dd_conflict" }] }),
  /** the player sheet: one player's season and his team's schedule */
  playerSheet: (p: { playerId: string; proTeamId: string; seasonId: string }): Needs => ({ sport: [...sportBasics(), ...playerSheet(p.playerId, p.proTeamId, p.seasonId)] }),
  game: (p: { gameId: string }): Needs => ({ sport: [...sportBasics(), ...gameDetail(p.gameId)] }),
};
export type ScreenName = keyof typeof screens;
