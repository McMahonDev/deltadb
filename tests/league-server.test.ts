/**
 * Phase 1b prototypes: the league's server logic with the mechanisms the library has today (`onWrite` hooks and `HubConfig.onAlarm`).
 * Each test drives real devices (Drizzle on a local SQLite, the sync engine, a real HubCore) and fires the alarm the way a Durable Object would.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import * as s from "../examples/benchwarmer-league/schema.ts";
import { teamOnClock } from "../examples/benchwarmer-league/logic.ts";
import { createWorld, type Device, type World } from "../examples/benchwarmer-league/world.ts";

const rows = <T = any>(d: Device, sql: string, p: any[] = []) => d.replica.all<T>(sql, p).map((r) => ({ ...r }));
const hubRows = <T = any>(w: World, sql: string, p: any[] = []) => w.hub.db.all<T>(sql, p).map((r) => ({ ...r }));
const last = (d: Device) => d.rejected[d.rejected.length - 1];

// ---- the draft clock --------------------------------------------------------------------------------------------------------------------------
test("draft: the hub stamps the clock, arms the alarm, makes the pick when time runs out, and the queue and autodraft are honoured", async () => {
  const w = createWorld({ stage: "predraft", teams: 4, rounds: 3, players: 40 });
  const { hub, data } = w;
  const [t1, t2, t3, t4] = data.teamIds, pool = data.playerIds;
  const [u1, u2, u3, u4] = ["u1", "u2", "u3", "u4"].map((u) => w.device(u));
  const start = hub.clock.now;
  assert.equal(w.alarmAt() !== null && w.alarmAt()! > start, true, "the weekly housekeeping alarm is armed");

  // the commissioner says `live`; the hub says when the first pick runs out, with ITS clock, and arms the alarm for it
  await u1.db.update(s.draft).set({ status: "live" }).where(eq(s.draft.id, data.leagueId)); w.settle();
  assert.equal(hubRows(w, `SELECT status, pick_deadline_at d FROM draft`)[0].d, start + 90_000);
  assert.deepEqual(hubRows(w, `SELECT id, due_at FROM timer`), [{ id: "draft:lg1", due_at: start + 90_000 }]);
  assert.equal(w.alarmAt(), start + 500, "the hook queued notifications for other scopes: the alarm is armed to deliver them");
  await w.flush();
  assert.equal(w.alarmAt(), start + 90_000, "then it is armed for the earliest timer");
  assert.equal(rows(u4, `SELECT status FROM league`)[0].status, "drafting");
  assert.equal(rows(u3, `SELECT COUNT(*) n FROM timer`).length, 1, "a device can still run the query...");
  assert.equal(rows(u3, `SELECT COUNT(*) n FROM timer`)[0].n, 0, "...but the timer table never reached it: it is server-only");

  // a client cannot write the clock itself
  await u1.db.update(s.draft).set({ pickDeadlineAt: new Date(start + 1e9) } as any).where(eq(s.draft.id, data.leagueId)); w.settle();
  assert.match(last(u1).detail, /pick_deadline_at is not writable by clients/);

  // pick 1 by a human, 30 s in: the clock restarts from the hub's now
  hub.clock.now = start + 30_000;
  const pick = (d: Device, overall: number, playerId: string) => d.db.insert(s.draftPick).values({ id: `lg1:${overall}`, draftId: "lg1", leagueId: "lg1", overall, round: Math.ceil(overall / 4), teamId: teamOnClock(data.teamIds, overall), playerId, cardKind: null, pickedBy: d.userId, auto: false, pickedAt: new Date(0) });
  await pick(u1, 1, pool[0]); w.settle(); await w.flush();
  assert.equal(hubRows(w, `SELECT pick_deadline_at d, current_pick c FROM draft`)[0].d, start + 30_000 + 90_000);
  assert.equal(w.alarmAt(), start + 120_000);
  assert.equal(hubRows(w, `SELECT auto, picked_by FROM draft_pick WHERE overall = 1`)[0].picked_by, "u1");

  // team 2 queued a player; team 3 turned autodraft on; team 4 did nothing. Team 2's clock runs out:
  await u2.db.insert(s.draftQueue).values({ id: "q-t2", leagueId: "lg1", teamId: t2, playerId: pool[15], rank: 1 });
  await u3.db.update(s.fantasyTeam).set({ autodraft: true }).where(eq(s.fantasyTeam.id, t3)); w.settle();
  const fired = await w.fire();
  assert.equal(fired, true);
  assert.equal(hub.clock.now, start + 120_000);
  const p2 = hubRows(w, `SELECT * FROM draft_pick WHERE overall = 2`)[0];
  assert.deepEqual([p2.team_id, p2.player_id, p2.auto, p2.picked_by], [t2, pool[15], 1, null], "the alarm picked the queued player for team 2");
  // team 3 is on autodraft: its pick followed in the same alarm run, with the best ADP left (pool[1]); team 4 is now on the clock with a full clock
  const p3 = hubRows(w, `SELECT * FROM draft_pick WHERE overall = 3`)[0];
  assert.deepEqual([p3.team_id, p3.player_id, p3.auto], [t3, pool[1], 1]);
  assert.equal(hubRows(w, `SELECT current_pick c, pick_deadline_at d FROM draft`)[0].c, 4);
  assert.equal(w.alarmAt(), start + 120_000 + 90_000);
  assert.equal(rows(u4, `SELECT COUNT(*) n FROM draft_pick`)[0].n, 3, "every device saw the autopicks as ordinary rows");
  assert.equal(rows(u4, `SELECT acquired_via FROM roster_entry WHERE player_id = ?`, [pool[15]])[0].acquired_via, "draft");

  // the alarm firing twice (a Durable Object retries alarms) picks nothing more
  await hub.core.alarm(); w.settle();
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM draft_pick`)[0].n, 3);

  // pause keeps the remaining time; resume gives it back from the hub's now; the timer goes away while paused
  hub.clock.now += 20_000;
  await u1.db.update(s.draft).set({ status: "paused" }).where(eq(s.draft.id, data.leagueId)); w.settle();
  assert.equal(hubRows(w, `SELECT paused_remaining_ms r, pick_deadline_at d FROM draft`)[0].r, 70_000);
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM timer WHERE kind = 'draft'`)[0].n, 0);
  hub.clock.now += 3_600_000;
  await u1.db.update(s.draft).set({ status: "live" }).where(eq(s.draft.id, data.leagueId)); w.settle();
  assert.equal(hubRows(w, `SELECT pick_deadline_at d FROM draft`)[0].d, hub.clock.now + 70_000);

  // undo takes back the last pick: the player is free again, the clock is on that pick again
  await u1.db.delete(s.draftPick).where(eq(s.draftPick.id, "lg1:3")); w.settle();
  assert.deepEqual(hubRows(w, `SELECT current_pick c FROM draft`), [{ c: 3 }]);
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM roster_entry WHERE player_id = ?`, [pool[1]])[0].n, 0);
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM draft_pick`)[0].n, 2);
  await u2.db.delete(s.draftPick).where(eq(s.draftPick.id, "lg1:2")); w.settle();
  assert.match(last(u2).detail, /only the commissioner/);
  await u1.db.delete(s.draftPick).where(eq(s.draftPick.id, "lg1:1")); w.settle();
  assert.match(last(u1).detail, /only the last pick/);

  // run the rest of the draft on the clock alone: nobody picks, the alarm does (team 3 is on autodraft, the rest take their turn at the deadline)
  let fires = 0;
  while (hubRows(w, `SELECT status FROM draft`)[0].status !== "complete" && fires++ < 20) await w.fire();
  assert.equal(hubRows(w, `SELECT status FROM draft`)[0].status, "complete", JSON.stringify({ fires, draft: hubRows(w, `SELECT * FROM draft`), timers: hubRows(w, `SELECT * FROM timer`), alarm: w.alarmAt(), now: hub.clock.now }));
  assert.equal(hubRows(w, `SELECT status FROM league`)[0].status, "inseason");
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM roster_entry`)[0].n, 12);
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM draft_pick WHERE auto = 1`)[0].n >= 10, true);
  assert.deepEqual(hubRows(w, `SELECT id, kind FROM timer`).map((t) => t.id), ["waivers:lg1"], "the draft timer is gone and the waiver run is scheduled");
  assert.equal(rows(u2, `SELECT COUNT(*) n FROM roster_entry`)[0].n, 12);
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM draft_pick GROUP BY team_id`).every((r) => r.n === 3), true);

  // the notifications for other scopes were delivered by the alarm into each person's own scope, once each
  const n2 = w.userHub("u2").db.all<any>(`SELECT kind, title FROM notification WHERE user_id = 'u2' ORDER BY id`);
  assert.ok(n2.some((n) => n.title === "You are on the clock"), JSON.stringify(n2));
  assert.equal(new Set(w.userHub("u2").db.all<any>(`SELECT id FROM notification`).map((r) => r.id)).size, w.userHub("u2").db.all<any>(`SELECT id FROM notification`).length);
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM outbox WHERE delivered_at IS NULL`)[0].n, 0, "the outbox is drained");
});

test("draft: the object is evicted between the pick and the alarm; the timer is a row, so the pick still happens", async () => {
  const w = createWorld({ stage: "predraft", teams: 4, rounds: 3, players: 40 });
  const u1 = w.device("u1"), start = w.hub.clock.now;
  await u1.db.update(s.draft).set({ status: "live" }).where(eq(s.draft.id, "lg1")); w.settle();
  w.hub.restart(); // a new HubCore on the same database: nothing in memory survived
  assert.deepEqual(hubRows(w, `SELECT due_at FROM timer`), [{ due_at: start + 90_000 }]);
  w.hub.clock.now = start + 91_000;
  await w.hub.core.alarm();
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM draft_pick`)[0].n, 1);
});

test("draft: the lottery shuffle is the server's, and the order is validated", async () => {
  const w = createWorld({ stage: "predraft", teams: 8, rounds: 2, players: 40 });
  const u1 = w.device("u1");
  await u1.db.update(s.draft).set({ orderMethod: "random" }).where(eq(s.draft.id, "lg1")); w.settle();
  const before = hubRows(w, `SELECT "order" o FROM draft`)[0].o;
  await u1.db.update(s.draft).set({ lotteryAt: new Date(1) }).where(eq(s.draft.id, "lg1")); w.settle();
  const after = hubRows(w, `SELECT "order" o, lottery_at l FROM draft`)[0];
  assert.equal(after.l, w.hub.clock.now, "the time is the hub's");
  assert.deepEqual([...JSON.parse(after.o)].sort(), [...JSON.parse(before)].sort(), "the same teams");
  assert.equal(rows(u1, `SELECT "order" o FROM draft`)[0].o, after.o, "the device shows the order the server drew");
  await u1.db.update(s.draft).set({ order: JSON.stringify(["lg1-t1", "lg1-t1"]) as any }).where(eq(s.draft.id, "lg1")); w.settle();
  assert.match(last(u1).detail, /already|must list every team once|lottery/);
});

test("teams: the commissioner adds a placeholder team before the draft; the hub appends it to the order and to waiver priority", async () => {
  const w = createWorld({ stage: "predraft", teams: 4, rounds: 2, players: 40 });
  const u1 = w.device("u1"), u2 = w.device("u2");
  await u2.db.insert(s.fantasyTeam).values({ id: "lg1-t5", leagueId: "lg1", name: "Bye Week Bandits", abbr: "BWB", waiverPriority: 99, franchiseId: "lg1-t5", createdAt: new Date(0) }); w.settle();
  assert.match(last(u2).detail, /only the commissioner/);
  await u1.db.insert(s.fantasyTeam).values({ id: "lg1-t5", leagueId: "lg1", name: "Bye Week Bandits", abbr: "BWB", waiverPriority: 99, franchiseId: "lg1-t5", createdAt: new Date(0) }); w.settle();
  assert.equal(hubRows(w, `SELECT waiver_priority p FROM fantasy_team WHERE id = 'lg1-t5'`)[0].p, 5);
  assert.deepEqual(JSON.parse(hubRows(w, `SELECT "order" o FROM draft`)[0].o).at(-1), "lg1-t5");
  assert.equal(rows(u2, `SELECT COUNT(*) n FROM fantasy_team`)[0].n, 5);
});

// ---- trades -------------------------------------------------------------------------------------------------------------------------------------
const inseason = () => createWorld({ stage: "inseason", teams: 4, rounds: 4, players: 60, playedWeeks: 2 });
const itemOf = (w: World, tradeId: string, from: string) => hubRows(w, `SELECT player_id FROM trade_item WHERE trade_id = ? AND from_team_id = ?`, [tradeId, from])[0].player_id as string;
const propose = (d: Device, w: World, id: string, from: string, to: string, give: string, get: string) => {
  const now = new Date(w.hub.clock.now);
  return d.db.batch([
    d.db.insert(s.trade).values({ id, leagueId: "lg1", proposerTeamId: from, receiverTeamId: to, status: "proposed", note: null, proposerDrops: [], receiverDrops: [], proposedBy: d.userId, createdAt: now, expiresAt: now }),
    d.db.insert(s.tradeItem).values({ id: `${id}:1`, tradeId: id, leagueId: "lg1", fromTeamId: from, toTeamId: to, playerId: give }),
    d.db.insert(s.tradeItem).values({ id: `${id}:2`, tradeId: id, leagueId: "lg1", fromTeamId: to, toTeamId: from, playerId: get }),
  ]);
};
const status = (w: World, id: string) => hubRows(w, `SELECT status, reason FROM trade WHERE id = ?`, [id])[0];
const owner = (w: World, playerId: string) => hubRows(w, `SELECT team_id t FROM roster_entry WHERE player_id = ?`, [playerId])[0]?.t;

test("trade: accept opens a review the hub times, the league can veto it, and enough vetoes stop it at once", async () => {
  const w = inseason();
  const [t1, t2, t3, t4] = w.data.teamIds;
  const [u1, u2, u3, u4] = ["u1", "u2", "u3", "u4"].map((u) => w.device(u));
  const now = w.hub.clock.now;
  // the proposer's own timestamps are replaced by the hub's: it expires after the league's offer time, whatever the device wrote
  await propose(u3, w, "tr-x", t3, t4, "p", "q"); w.settle();
  await propose(u1, w, "tr-a", t1, t3, itemOf(w, "lg1:tr1", t1), "?"); w.settle();
  assert.match(last(u1).detail, /that player is not on that team|is no longer|not on that/, "an item must be the sender's own player: " + JSON.stringify(last(u1)));
  assert.equal(status(w, "lg1:tr1").status, "proposed");
  // the receiver accepts: the hub validates against the rosters as they are now and opens the review (24 h)
  await u2.db.update(s.trade).set({ status: "review" }).where(eq(s.trade.id, "lg1:tr1")); w.settle();
  const t = hubRows(w, `SELECT * FROM trade WHERE id = 'lg1:tr1'`)[0];
  assert.deepEqual([t.status, t.responded_at, t.review_ends_at], ["review", now, now + 24 * 3600_000]);
  assert.equal(rows(u4, `SELECT review_ends_at r FROM trade`)[0].r, now + 24 * 3600_000, "every device sees the review end the hub chose");
  assert.equal(hubRows(w, `SELECT due_at FROM timer WHERE id = 'trade:lg1:tr1'`)[0].due_at, now + 24 * 3600_000);
  // the two teams of the trade do not vote; two other teams veto, and the second veto stops it in the same commit
  await u2.db.insert(s.tradeVote).values({ id: `lg1:tr1:${t2}`, tradeId: "lg1:tr1", leagueId: "lg1", teamId: t2, veto: true, at: new Date(0) }); w.settle();
  assert.match(last(u2).detail, /do not vote/);
  await u3.db.insert(s.tradeVote).values({ id: `lg1:tr1:${t3}`, tradeId: "lg1:tr1", leagueId: "lg1", teamId: t3, veto: true, at: new Date(0) }); w.settle();
  assert.equal(status(w, "lg1:tr1").status, "review", "one veto of two");
  await u4.db.insert(s.tradeVote).values({ id: `lg1:tr1:${t4}`, tradeId: "lg1:tr1", leagueId: "lg1", teamId: t4, veto: true, at: new Date(0) }); w.settle();
  assert.deepEqual(status(w, "lg1:tr1"), { status: "vetoed", reason: "The league vetoed this trade." });
  assert.equal(rows(u1, `SELECT status FROM trade WHERE id = 'lg1:tr1'`)[0].status, "vetoed");
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM timer WHERE id = 'trade:lg1:tr1'`)[0].n, 0, "its timer is gone");
  assert.equal(owner(w, itemOf(w, "lg1:tr1", t1)), t1, "nobody moved");
});

test("trade: the review ends on the alarm, the trade executes, trades that wanted the same players fail, and the commissioner can reverse it", async () => {
  const w = inseason();
  const [t1, t2, t3] = w.data.teamIds;
  const [u1, u2, u3] = ["u1", "u2", "u3"].map((u) => w.device(u));
  const a = itemOf(w, "lg1:tr1", t1), b = itemOf(w, "lg1:tr1", t2), c = hubRows(w, `SELECT player_id p FROM roster_entry WHERE team_id = ? LIMIT 1`, [t3])[0].p as string;
  await propose(u1, w, "tr-2", t1, t3, a, c); w.settle(); // the same player of team 1 is offered a second time
  assert.equal(status(w, "tr-2").status, "proposed", JSON.stringify(last(u1)));
  await u2.db.update(s.trade).set({ status: "review" }).where(eq(s.trade.id, "lg1:tr1")); w.settle();
  const ends = hubRows(w, `SELECT review_ends_at r FROM trade WHERE id = 'lg1:tr1'`)[0].r;
  await w.flush(); // deliver the outbox
  // before the review ends the alarm does nothing to it
  await w.fire(ends - 1000); assert.equal(status(w, "lg1:tr1").status, "review");
  await w.fire(ends);
  assert.equal(status(w, "lg1:tr1").status, "completed", JSON.stringify(status(w, "lg1:tr1")));
  assert.deepEqual([owner(w, a), owner(w, b)], [t2, t1], "the players changed teams");
  assert.deepEqual(hubRows(w, `SELECT slot, acquired_via v FROM roster_entry WHERE player_id = ?`, [a])[0], { slot: "BN", v: "trade" });
  assert.deepEqual(status(w, "tr-2"), { status: "failed", reason: "A player or pick in this trade went into another trade." });
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM "transaction" WHERE kind = 'trade'`)[0].n, 2);
  assert.equal(rows(u3, `SELECT team_id t FROM roster_entry WHERE player_id = ?`, [a])[0].t, t2, "a third manager's device shows it");
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM timer WHERE kind = 'trade'`)[0].n, 0);
  assert.ok(w.userHub("u2").db.all(`SELECT 1 FROM notification WHERE title = 'Trade completed'`).length === 1, "the managers were told, in their own scopes");
  // reverse: only the commissioner; players go back to where they came from
  await u2.db.update(s.trade).set({ status: "reversed" }).where(eq(s.trade.id, "lg1:tr1")); w.settle();
  assert.match(last(u2).detail, /only the commissioner can reverse/);
  await u1.db.update(s.trade).set({ status: "reversed" }).where(eq(s.trade.id, "lg1:tr1")); w.settle();
  assert.deepEqual([owner(w, a), owner(w, b), status(w, "lg1:tr1").status], [t1, t2, "reversed"]);
});

test("trade: a stale accept is refused with a reason, a roster that moved during review fails the trade, an offer that nobody answers expires, no review period completes at once", async () => {
  const w = inseason();
  const [t1, t2] = w.data.teamIds;
  const [u1, u2] = ["u1", "u2"].map((u) => w.device(u));
  const a = itemOf(w, "lg1:tr1", t1);
  // team 1 drops the player it offered: the receiver's accept is refused, and the device rolls back
  await u1.db.delete(s.rosterEntry).where(eq(s.rosterEntry.id, `lg1:${a}`)); w.settle();
  assert.equal(owner(w, a), undefined);
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM player_waiver WHERE player_id = ?`, [a])[0].n, 1, "the drop put him on waivers (a hook)");
  await u2.db.update(s.trade).set({ status: "review" }).where(eq(s.trade.id, "lg1:tr1")); w.settle();
  assert.match(last(u2).detail, /is no longer on that roster/);
  assert.equal(rows(u2, `SELECT status FROM trade`)[0].status, "proposed", "rolled back");
  // an unanswered offer expires with the hub's clock
  await w.fire(hubRows(w, `SELECT expires_at e FROM trade WHERE id = 'lg1:tr1'`)[0].e);
  assert.deepEqual(status(w, "lg1:tr1"), { status: "expired", reason: "The offer ran out." });

  // a review that ends after a roster moved: the trade fails instead of executing
  const w2 = inseason();
  const [v1, v2] = ["u1", "u2"].map((u) => w2.device(u));
  const b = itemOf(w2, "lg1:tr1", t2);
  await v2.db.update(s.trade).set({ status: "review" }).where(eq(s.trade.id, "lg1:tr1")); w2.settle();
  await v2.db.delete(s.rosterEntry).where(eq(s.rosterEntry.id, `lg1:${b}`)); w2.settle(); // the receiver drops its own player during the review
  await w2.fire(hubRows(w2, `SELECT review_ends_at r FROM trade`)[0].r);
  assert.equal(status(w2, "lg1:tr1").status, "failed");
  assert.match(status(w2, "lg1:tr1").reason, /no longer on that roster/);
  void v1;

  // a league with no review period: `review` is the request, `completed` is what the hub made of it, in one commit
  const w3 = inseason();
  const [x1, x2] = ["u1", "u2"].map((u) => w3.device(u));
  const a3 = itemOf(w3, "lg1:tr1", t1);
  await x1.db.update(s.league).set({ settings: { ...JSON.parse(hubRows(w3, `SELECT settings s FROM league`)[0].s), tradeReviewHours: 0 } }).where(eq(s.league.id, "lg1")); w3.settle();
  await x2.db.update(s.trade).set({ status: "review" }).where(eq(s.trade.id, "lg1:tr1")); w3.settle();
  assert.equal(status(w3, "lg1:tr1").status, "completed");
  assert.equal(owner(w3, a3), t2);
  assert.equal(rows(x1, `SELECT status FROM trade WHERE id = 'lg1:tr1'`)[0].status, "completed", "the proposer's device ends on the hub's answer");
});

// ---- waivers ------------------------------------------------------------------------------------------------------------------------------------
const claim = (d: Device, id: string, team: string, add: string, drop: string | null, bid: number, rank = 1) =>
  d.db.insert(s.waiverClaim).values({ id, leagueId: "lg1", teamId: team, addPlayerId: add, dropPlayerId: drop, bid, rank, status: "pending", createdAt: new Date(0) });

test("waivers: claims are private while pending, the daily run resolves them in one commit, and the results arrive as rows", async () => {
  const w = inseason();
  const { hub, data } = w;
  const [t1, t2, t3, t4] = data.teamIds;
  const [u1, u2, u3, u4] = ["u1", "u2", "u3", "u4"].map((u) => w.device(u));
  const free = hubRows(w, `SELECT id FROM player WHERE id NOT IN (SELECT player_id FROM roster_entry) ORDER BY id`).map((r) => r.id as string);
  const drop = (team: string) => hubRows(w, `SELECT player_id p FROM roster_entry WHERE team_id = ? ORDER BY player_id DESC LIMIT 1`, [team])[0].p as string;
  const [x, y] = [free[10], free[11]];
  // the generator already made two pending claims (teams 1 and 2); add: t3 and t4 want the same player, t3 bids more; t2 also bids on y with too little... refused on arrival
  await claim(u3, "c3", t3, x, drop(t3), 30); await claim(u4, "c4", t4, x, drop(t4), 10); w.settle();
  await claim(u2, "c-big", t2, y, null, 5000); w.settle();
  assert.match(last(u2).detail, /whole number of dollars you have left/);
  assert.equal(rows(u3, `SELECT COUNT(*) n FROM waiver_claim WHERE team_id = '${t4}' AND status = 'pending'`)[0].n, 0, "u4's pending claim is not on u3's device");
  assert.equal(rows(u4, `SELECT COUNT(*) n FROM waiver_claim WHERE id = 'c4'`)[0].n, 1);
  const faabBefore = Object.fromEntries(hubRows(w, `SELECT id, faab_remaining f FROM fantasy_team`).map((r) => [r.id, r.f]));
  const pending = hubRows(w, `SELECT * FROM waiver_claim WHERE status = 'pending' ORDER BY id`);
  assert.equal(pending.length, 4);
  const run = hubRows(w, `SELECT due_at d FROM timer WHERE id = 'waivers:lg1'`)[0].d;
  assert.ok(run > hub.clock.now && run - hub.clock.now < 86_400_000, "the next 10:00");

  await w.fire(run);
  const res = Object.fromEntries(hubRows(w, `SELECT id, status, reason FROM waiver_claim`).map((r) => [r.id, r]));
  assert.equal(res.c3.status, "won");
  assert.deepEqual([res.c4.status, res.c4.reason], ["lost", "Another team had a higher claim."]);
  assert.equal(res["lg1:wc1"].status, "won"); assert.equal(res["lg1:wc2"].status, "won");
  assert.equal(owner(w, x), t3);
  // FAAB paid, drops went to waivers (until the next run), the feed has add_drop, rosters kept their size
  assert.equal(hubRows(w, `SELECT faab_remaining f FROM fantasy_team WHERE id = ?`, [t3])[0].f, faabBefore[t3] - 30);
  assert.equal(hubRows(w, `SELECT faab_remaining f FROM fantasy_team WHERE id = ?`, [t4])[0].f, faabBefore[t4], "the loser keeps its money");
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM player_waiver`)[0].n, 3, "three winners dropped someone: the dropped are on waivers");
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM "transaction" WHERE kind = 'add_drop'`)[0].n, 3);
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM roster_entry WHERE team_id = ?`, [t3])[0].n, 4);
  assert.equal(hubRows(w, `SELECT due_at d FROM timer WHERE id = 'waivers:lg1'`)[0].d, run + 86_400_000, "the next run is tomorrow");
  // the results are public rows now, on every device
  assert.deepEqual(rows(u1, `SELECT id, status FROM waiver_claim ORDER BY id`).map((r) => r.status).sort(), ["lost", "lost", "lost", "won", "won", "won"].sort());
  assert.equal(rows(u2, `SELECT status FROM waiver_claim WHERE id = 'c4'`)[0].status, "lost");
  assert.equal(w.userHub("u3").db.all<any>(`SELECT title FROM notification WHERE title LIKE '%claim%'`).length, 1);
  assert.equal(hubRows(w, `SELECT COUNT(*) n FROM outbox WHERE delivered_at IS NULL`)[0].n, 0);
  void u1;
});

test("waivers: a claim on a player who is still on waivers waits for the run after he clears; a claim whose roster filled up fails with the reason", async () => {
  const w = inseason();
  const [t1, t2, t3] = w.data.teamIds;
  const u3 = w.device("u3");
  const free = hubRows(w, `SELECT id FROM player WHERE id NOT IN (SELECT player_id FROM roster_entry) ORDER BY id`).map((r) => r.id as string);
  const run1 = hubRows(w, `SELECT due_at d FROM timer WHERE id = 'waivers:lg1'`)[0].d;
  // the free agent was just dropped: he clears at the run after tomorrow's... here: in two days
  w.hub.core.ingestRows({ rows: [{ t: "player_waiver", row: { id: `lg1:${free[3]}`, league_id: "lg1", player_id: free[3], until: run1 + 86_400_000 } }] }); w.settle();
  const bn = (team: string) => hubRows(w, `SELECT player_id p FROM roster_entry WHERE team_id = ? ORDER BY player_id DESC`, [team]).map((r) => r.p as string);
  await claim(u3, "late", t3, free[3], bn(t3)[0], 1); w.settle();
  // a claim with no drop while the roster is full (4 starters rounds... fill it up by hand to the limit)
  const full = 9 + 6;
  const have = hubRows(w, `SELECT COUNT(*) n FROM roster_entry WHERE team_id = ?`, [t3])[0].n as number;
  w.hub.core.ingestRows({ rows: Array.from({ length: full - have }, (_, i) => ({ t: "roster_entry", row: { id: `lg1:fill${i}`, league_id: "lg1", team_id: t3, player_id: free[20 + i], slot: "BN", acquired_via: "free_agent", acquired_at: 1 } })) }); w.settle();
  await claim(u3, "nodrop", t3, free[4], null, 1, 2); w.settle();
  await w.fire(run1);
  assert.equal(hubRows(w, `SELECT status FROM waiver_claim WHERE id = 'late'`)[0].status, "pending", "his waiting period is not over");
  assert.deepEqual(hubRows(w, `SELECT status, reason FROM waiver_claim WHERE id = 'nodrop'`)[0], { status: "failed", reason: "Your roster is full." });
  await w.fire(run1 + 86_400_000);
  assert.equal(hubRows(w, `SELECT status FROM waiver_claim WHERE id = 'late'`)[0].status, "won", "the next day he is free to claim: " + JSON.stringify(hubRows(w, `SELECT * FROM waiver_claim WHERE id = 'late'`)));
  void t1; void t2;
});

test("waivers: a standard (priority) league: the winner moves to the back, losers keep their place", async () => {
  const w = inseason();
  const [t1, t2, t3, t4] = w.data.teamIds;
  const [u1, u2, u3] = ["u1", "u2", "u3"].map((u) => w.device(u));
  await u1.db.update(s.league).set({ settings: { ...JSON.parse(hubRows(w, `SELECT settings s FROM league`)[0].s), waiver: { type: "standard", budget: 0, rolling: true, periodDays: 1, processHour: 10 } } }).where(eq(s.league.id, "lg1")); w.settle();
  w.hub.core.ingest({ statements: [{ sql: `UPDATE waiver_claim SET status = 'canceled' WHERE status = 'pending'` }] }); w.settle();
  const free = hubRows(w, `SELECT id FROM player WHERE id NOT IN (SELECT player_id FROM roster_entry) ORDER BY id`).map((r) => r.id as string);
  const bn = (team: string) => hubRows(w, `SELECT player_id p FROM roster_entry WHERE team_id = ? ORDER BY player_id DESC`, [team])[0].p as string;
  // teams 3, 2 and 1 all want the same player; team 1 has the best priority, then 2, then 3
  await claim(u3, "s3", t3, free[0], bn(t3), 0); await claim(u2, "s2", t2, free[0], bn(t2), 0); await claim(u1, "s1", t1, free[0], bn(t1), 0); w.settle();
  await w.fire(hubRows(w, `SELECT due_at d FROM timer WHERE id = 'waivers:lg1'`)[0].d);
  assert.deepEqual(hubRows(w, `SELECT id, status FROM waiver_claim WHERE id LIKE 's%' ORDER BY id`).map((r) => `${r.id}:${r.status}`), ["s1:won", "s2:lost", "s3:lost"]);
  assert.deepEqual(hubRows(w, `SELECT id FROM fantasy_team ORDER BY waiver_priority`).map((r) => r.id), [t2, t3, t4, t1], "team 1 won and moved to the back");
});
