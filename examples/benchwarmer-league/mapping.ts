/**
 * All 74 of Benchwarmer's Zero mutators (packages/zero/src: mutators.ts, waivers.ts, trades.ts, offseason.ts, cards.ts, rules.ts) and what
 * each becomes with deltadb. One row per mutator; `tests/league-client.test.ts` checks that every `built` row has the function or the
 * job it names, so this table cannot drift from the code.
 *
 *   plain  the client writes rows with Drizzle; the table's `policy` (and SQL constraints) is the whole rule
 *   hook   a plain write, plus an `onWrite` hook on the hub (server-derived rows, server clock or randomness, cross-row rules, notifications)
 *   timer  the server does it at a time, not because a client asked: a `timer` row, run by `HubConfig.onAlarm`
 *   worker lifecycle or an external system: the Worker in front of the scopes (trusted `ingest`), not a client write
 *
 *   built   implemented here and covered by a test (`impl` names the action or job)
 *   mapped  classified from reading its code, not built (`why` says what it needs)
 */
export type How = "plain" | "hook" | "timer" | "worker";
export interface Mapped { name: string; how: How; scope: "league" | "user" | "worker"; status: "built" | "mapped"; impl?: string; why: string }

const b = (name: string, how: How, impl: string, why: string, scope: Mapped["scope"] = "league"): Mapped => ({ name, how, scope, status: "built", impl, why });
const m = (name: string, how: How, why: string, scope: Mapped["scope"] = "league"): Mapped => ({ name, how, scope, status: "mapped", why });

export const MUTATORS: Mapped[] = [
  // league / team
  m("league.create", "worker", "a new scope: the Worker creates the league's Durable Object, seeds it with `ingestRows`, and writes the membership into the user's scope", "worker"),
  b("league.rename", "plain", "league.rename", "UPDATE league; policy: commissioner"),
  b("league.setDuesPaid", "plain", "league.setDuesPaid", "UPDATE league_member; policy: commissioner"),
  b("league.addPlaceholderTeams", "hook", "league.addPlaceholderTeams", "INSERT fantasy_team (commissioner, before the draft); hook appends the team to the draft order and the waiver priority"),
  b("team.rename", "plain", "team.rename", "UPDATE fantasy_team; policy: own team"),
  b("team.setAutodraft", "plain", "team.setAutodraft", "UPDATE fantasy_team.autodraft; the draft clock reads it"),
  m("team.decideLeft", "hook", "commissioner decides keep or release for a team whose manager left; release drops the roster to waivers: a hook on fantasy_team, same code as roster.drop"),
  // draft
  b("draft.setup", "plain", "draft.setup", "UPDATE draft while scheduled (rounds, seconds, order); policy validates the order lists every team once"),
  b("draft.start", "hook", "draft.start", "UPDATE draft.status = live; hook stamps the deadline with the hub's clock and writes the timer"),
  b("draft.pause", "hook", "draft.pause", "UPDATE draft.status = paused; hook keeps the remaining time, clears the timer"),
  b("draft.resume", "hook", "draft.resume", "UPDATE draft.status = live; hook gives the remaining time back"),
  b("draft.pick", "hook", "draft.pick", "INSERT draft_pick; policy checks turn and role; hook adds the roster entry, moves the clock, completes the draft"),
  b("draft.autopick", "timer", "timer:draft", "the clock's alarm makes the pick with the same consequences code (draft-clock.ts)"),
  b("draft.undo", "hook", "draft.undo", "DELETE draft_pick (commissioner, last pick only); hook gives the player back and winds the clock"),
  b("draft.queueAdd", "plain", "draft.queueAdd", "INSERT draft_queue; policy: own team"),
  b("draft.queueRemove", "plain", "draft.queueRemove", "DELETE draft_queue"),
  // lineup / roster
  b("lineup.move", "plain", "lineup.move", "up to three UPDATEs of roster_entry.slot in a legal order; one starter per slot is a partial UNIQUE index, 'can play this slot' is the hook's check"),
  b("lineup.auto", "plain", "lineup.auto", "the same pure `autoLineup` the app shows, written as one batch"),
  b("lineup.set", "plain", "lineup.set", "one batch of slot UPDATEs"),
  b("lineupDay.set", "plain", "lineupDay.set", "upsert one lineup_plan row (daily sports); policy: own team"),
  b("roster.add", "hook", "roster.add", "[DELETE roster_entry,] INSERT roster_entry in one batch; hook checks the roster limit and writes the activity feed; policy checks waivers and locks"),
  b("roster.drop", "hook", "roster.drop", "DELETE roster_entry; hook puts the player on waivers (server clock) and writes the feed"),
  // waivers
  b("waivers.claim", "plain", "waivers.claim", "INSERT waiver_claim; policy checks the player is free, the drop is yours, the bid fits your FAAB"),
  b("waivers.update", "plain", "waivers.update", "UPDATE a pending claim's bid or drop"),
  b("waivers.cancel", "plain", "waivers.cancel", "UPDATE status = canceled (pending claims only)"),
  b("waivers.reorder", "plain", "waivers.reorder", "one batch of rank UPDATEs"),
  b("waivers.setOrder", "plain", "waivers.setOrder", "UPDATE fantasy_team.waiver_priority (the commissioner's column)"),
  b("waivers.process", "timer", "timer:waivers", "the daily run: resolve every ripe claim in one commit (waiver-run.ts), results are rows"),
  // trades
  b("trades.propose", "hook", "trades.propose", "INSERT trade + items in one batch; policy checks each item is the sender's; hook stamps the expiry and starts its timer"),
  b("trades.accept", "hook", "trades.accept", "UPDATE trade.status = review (the request); hook validates against the rosters now, then opens the review or executes (trade-exec.ts)"),
  b("trades.reject", "plain", "trades.reject", "UPDATE status (receiver); the hook clears the timer"),
  b("trades.cancel", "plain", "trades.cancel", "UPDATE status (proposer)"),
  b("trades.vote", "hook", "trades.vote", "INSERT trade_vote; hook vetoes the trade when enough teams said so"),
  b("trades.approve", "hook", "trades.approve", "commissioner UPDATE review -> completed; the same execution as accept"),
  b("trades.veto", "plain", "trades.veto", "commissioner UPDATE review -> vetoed"),
  b("trades.reverse", "hook", "trades.reverse", "commissioner UPDATE completed -> reversed; hook moves players and picks back"),
  b("trades.process", "timer", "timer:trade", "offers that ran out expire; reviews that ended execute or fail"),
  // offseason
  m("offseason.openBallot", "hook", "UPDATE league.ballot_closes_at (commissioner); a hook writes the closing timer and notifies; same shape as draft.start"),
  m("offseason.closeBallot", "hook", "UPDATE league.ballot_closes_at = now; the hook resolves the ballot: tally per proposal (logic.ts `tally`), apply passed settings changes"),
  m("offseason.resolveBallot", "timer", "the same resolution, at ballot_closes_at (timer kind `ballot`)"),
  b("offseason.propose", "plain", "offseason.propose", "INSERT proposal + the proposer's own yes in one batch (the rule-change validation is a pure function both sides can run)"),
  b("offseason.vote", "plain", "offseason.vote", "upsert proposal_vote; id = proposal:team"),
  b("offseason.withdraw", "plain", "offseason.withdraw", "UPDATE status; policy: the proposer, or the commissioner"),
  b("offseason.decide", "plain", "offseason.decide", "UPDATE a tied proposal (commissioner); the tie is a policy check on the row"),
  b("offseason.setNextDues", "plain", "offseason.setNextDues", "UPDATE league_member.next_dues_paid"),
  b("offseason.scheduleDraft", "plain", "draft.scheduleDraft", "UPDATE draft.scheduled_at (commissioner, draft not started)"),
  b("offseason.setOrderMethod", "plain", "draft.setOrderMethod", "UPDATE draft.order_method / order (commissioner, draft not started)"),
  b("offseason.runLottery", "hook", "draft.runLottery", "UPDATE draft.lottery_at; the hook shuffles the order with the hub's randomness"),
  // cards
  m("cards.play", "hook", "INSERT/replace card_play + card_signal; needs the week's kickoff times INSIDE the league scope (the lock check): the ingest Worker writes a slim `kickoff` row per pro team and period, the same way it writes lineup_lock"),
  m("cards.unplay", "hook", "DELETE card_play before its lock: the same kickoff data"),
  m("cards.lateSwap", "hook", "UPDATE card_play with a swap: roster arithmetic (pure `canPlay`) plus the kickoff data"),
  b("cards.discard", "plain", "cards.discard", "UPDATE card.status = discarded; policy: your own card, from your hand"),
  b("cards.bid", "plain", "cards.bid", "upsert card_bid; policy: the card is on the block, the bid fits your FAAB"),
  b("cards.cancelBid", "plain", "cards.cancelBid", "DELETE a pending card_bid"),
  m("cards.reveal", "timer", "at the week's first kickoff: flip the plays; a timer per week, written by the Worker with the kickoff data"),
  m("cards.deal", "hook", "the starting hands are dealt when trickPlays is switched on after the draft: a hook on the league row, or the Worker"),
  m("cards.auction", "timer", "close the lot at its waiver run: the same shape as waivers.process"),
  // rules
  m("settings.update", "hook", "UPDATE league.settings (commissioner); a hook runs the shared `settingsProblems` and marks the answered change request applied"),
  b("changeRequest.create", "plain", "changeRequest.create", "INSERT change_request; policy: you file as yourself"),
  b("changeRequest.vote", "plain", "changeRequest.vote", "upsert change_request_vote"),
  b("changeRequest.withdraw", "plain", "changeRequest.withdraw", "UPDATE status; policy: the author"),
  b("changeRequest.decide", "plain", "changeRequest.decide", "UPDATE status; policy: commissioner"),
  m("changeRequest.close", "timer", "close votes whose time is up: a timer per open request"),
  b("profile.update", "plain", "team.rename", "UPDATE fantasy_team name (and logo as a data-URL text): own team"),
  b("layout.save", "plain", "layout.save", "upsert user_layout in the user's own scope", "user"),
  b("visit.save", "plain", "visit.save", "upsert user_visit in the user's own scope", "user"),
  b("visit.viewed", "plain", "visit.viewed", "UPDATE user_visit", "user"),
  b("visit.clear", "plain", "visit.clear", "UPDATE user_visit.cleared", "user"),
  b("visit.unclear", "plain", "visit.unclear", "UPDATE user_visit.cleared", "user"),
  b("redzone.set", "plain", "redzone.set", "upsert redzone_screen (id = league:user); policy: your own"),
  b("notification.gameAlerts", "plain", "notification.gameAlerts", "UPDATE league_member.game_alerts (own row)"),
  b("notification.read", "plain", "notification.read", "UPDATE notification.read_at in the user's scope (only read_at is writable)", "user"),
  b("notification.readSome", "plain", "notification.readSome", "one batch of read_at UPDATEs", "user"),
  b("notification.readAll", "plain", "notification.readAll", "one batch of read_at UPDATEs", "user"),
];

export function summarize(rows: Mapped[] = MUTATORS) {
  const count = (f: (x: Mapped) => boolean) => rows.filter(f).length;
  const by = (how: How) => ({ total: count((x) => x.how === how), built: count((x) => x.how === how && x.status === "built") });
  return { total: rows.length, built: count((x) => x.status === "built"), plain: by("plain"), hook: by("hook"), timer: by("timer"), worker: by("worker") };
}
