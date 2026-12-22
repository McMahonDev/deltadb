/** Which slices of a league a screen holds. The first set is what opening a league needs; the others are loaded when a screen asks. */
import { eq, shape } from "../../src/schema/index.ts";
import type { Sub } from "../../src/core/protocol.ts";
import { card, cardBid, cardPlay, cardSignal, opponentRank, pickOwner, redzoneScreen, teamPeriodStat, weekRecap, draft, draftPick, draftQueue, fantasyTeam, league, leagueMember, lineupLock, lineupPlan, matchup, player, rosterEntry, trade, tradeItem, tradeVote, transaction, waiverClaim, playerWaiver, changeRequest, changeRequestVote, proposal, proposalVote } from "./schema.ts";

/** Opening a league: who is in it, the rosters, the draft, the activity feed. */
export const coreSubs = (): Sub[] => [
  shape(league).named("league").toSub(),
  shape(fantasyTeam).named("teams").toSub(),
  shape(leagueMember).named("members").toSub(),
  shape(draft).named("draft").toSub(),
  shape(rosterEntry).named("rosters").toSub(),
  shape(transaction).named("activity").toSub(),
  shape(player).named("players").toSub(),
  { id: "conflicts", table: "dd_conflict" },
];
/** The draft room. */
export const draftSubs = (): Sub[] => [shape(draftPick).named("picks").toSub(), shape(draftQueue).named("queue").toSub()];
/** The week's matchups only (lazy: a league has a whole schedule). */
export const weekSubs = (period: number): Sub[] => [shape(matchup).where(eq(matchup.period, period)).named(`matchups:${period}`).toSub()];
/** Lineup page. */
export const lineupSubs = (): Sub[] => [shape(lineupPlan).named("plans").toSub(), shape(lineupLock).named("locks").toSub(), shape(waiverClaim).named("claims").toSub(), shape(playerWaiver).named("waivers").toSub()];
/** Trades and league votes. */
export const tradeSubs = (): Sub[] => [shape(trade).named("trades").toSub(), shape(tradeItem).named("trade-items").toSub(), shape(tradeVote).named("trade-votes").toSub()];
export const voteSubs = (): Sub[] => [shape(changeRequest).named("requests").toSub(), shape(changeRequestVote).named("request-votes").toSub(), shape(proposal).named("proposals").toSub(), shape(proposalVote).named("proposal-votes").toSub()];
/** Trick Plays cards (a play is private to its team until the server reveals it: the hub filters, the shape does not have to). */
export const cardSubs = (): Sub[] => [shape(card).named("cards").toSub(), shape(cardPlay).named("card-plays").toSub(), shape(cardSignal).named("card-signals").toSub(), shape(cardBid).named("card-bids").toSub()];
/** Standings inputs, recaps, the RedZone screen setting. */
export const miscSubs = (): Sub[] => [shape(teamPeriodStat).named("period-stats").toSub(), shape(weekRecap).named("recaps").toSub(), shape(opponentRank).named("opp-ranks").toSub(), shape(pickOwner).named("pick-owners").toSub(), shape(redzoneScreen).named("redzone").toSub()];
/** Everything except the schedule (a league has a whole season of matchups: `weekSubs` loads the one on screen). */
export const allLeagueSubs = (): Sub[] => [...coreSubs(), ...draftSubs(), ...lineupSubs(), ...tradeSubs(), ...voteSubs(), ...cardSubs(), ...miscSubs()];
