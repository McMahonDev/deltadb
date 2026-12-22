/**
 * A league night, end to end, on synthetic data: the story Benchwarmer's own mutators, Zero rules and server jobs tell, told with
 * deltadb. Run it:   node --experimental-transform-types --no-warnings examples/benchwarmer-league/scenario.ts
 * The same function is the test in tests/benchwarmer.test.ts (it asserts as it goes; any broken rule throws).
 *
 *   1. Opening a league: four devices sync the league slices; server-only tables stay private.
 *   2. The draft: the commissioner starts it, managers pick on the clock, out-of-turn and double picks are refused, every pick drives
 *      the clock and the roster on the server (the onWrite hook), and the last pick closes the draft.
 *   3. Bench and start: a manager moves a player; two devices of one manager edit the same player (last write wins); another
 *      manager and a locked player are refused; the commissioner moves someone's player and the activity feed says so.
 *   4. A real conflict: two managers grab the same free agent (one owner per player), and a trade is accepted and withdrawn at once.
 *   5. Offline: a manager edits on a plane, the hub changes meanwhile, and everything reconciles on landing, including a write that is
 *      refused because the world moved.
 *   6. The commissioner reviews the conflict log; a manager sees only their own entries.
 */
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { pumpAll } from "../../src/client/loopback.ts";
import type { Row } from "../../src/core/db.ts";
import { teamOnClock } from "./rules.ts";
import * as s from "./schema.ts";
import { createWorld, type Device, type World } from "./world.ts";

export interface Step { n: number; title: string; notes: string[] }

export async function runScenario(log: (line: string) => void = () => {}): Promise<{ world: World; steps: Step[] }> {
  const w = createWorld({ stage: "predraft", teams: 4, rounds: 3, players: 40 });
  const { hub, data } = w;
  const commish = data.users[0];
  const steps: Step[] = [];
  let cur: Step;
  const step = (title: string) => { cur = { n: steps.length + 1, title, notes: [] }; steps.push(cur); log(`\n${cur.n}. ${title}`); };
  const note = (t: string) => { cur.notes.push(t); log(`   ${t}`); };
  const tick = (ms = 1000) => { hub.clock.now += ms; };
  const rows = <T = Row>(d: Device, sql: string, p: any[] = []) => d.replica.all<T>(sql, p).map((r) => ({ ...r }));
  const lastRejection = (d: Device) => d.rejected[d.rejected.length - 1];
  const [t1, t2, t3, t4] = data.teamIds;
  const pool = data.playerIds;

  // ---- 1 ---------------------------------------------------------------------------------------------------------------------------
  step("Opening the league");
  const u1 = w.device(commish, "laptop");
  const u2 = w.device("u2", "laptop");
  const u3 = w.device("u3", "laptop");
  const u4 = w.device("u4", "laptop");
  for (const d of [u1, u2, u3, u4]) {
    assert.equal(rows(d, `SELECT COUNT(*) n FROM fantasy_team`)[0].n, 4);
    assert.equal(rows(d, `SELECT COUNT(*) n FROM player`)[0].n, 40);
    assert.equal(rows(d, `SELECT COUNT(*) n FROM league_member`)[0].n, 4);
    assert.equal(d.replica.status, "live");
  }
  note(`4 devices synced the league: ${rows(u2, `SELECT COUNT(*) n FROM fantasy_team`)[0].n} teams, ${rows(u2, `SELECT COUNT(*) n FROM player`)[0].n} players, hub at seq ${hub.core.head()}`);
  // server-only tables: no read rule, so a subscription is refused and the rows never reach any device
  u2.replica.addSub({ id: "secrets", table: "league_secret" });
  u2.replica.addSub({ id: "invites", table: "league_invite" });
  w.settle();
  const refused = u2.replica.errors.filter((e) => e.code === "not_synced");
  assert.equal(refused.length, 2, "league_secret and league_invite cannot be subscribed to");
  assert.equal(rows(u2, `SELECT COUNT(*) n FROM league_secret`)[0].n, 0);
  assert.equal(hub.db.all<any>(`SELECT COUNT(*) n FROM league_secret`)[0].n, 1, "the hub has the invite token");
  note("league_secret and league_invite are server-only: subscriptions refused (not_synced), nothing was sent");

  // ---- 2 ---------------------------------------------------------------------------------------------------------------------------
  step("The draft");
  const draftDoc = () => hub.db.all<any>(`SELECT * FROM draft WHERE id = ?`, [data.leagueId])[0];
  const pickFor = (d: Device, overall: number, playerId: string, team = teamOnClock(data.teamIds, overall)) => d.db.insert(s.draftPick).values({
    id: `${data.leagueId}:${overall}`, draftId: data.leagueId, leagueId: data.leagueId, overall, round: Math.ceil(overall / 4), teamId: team, playerId,
    cardKind: null, pickedBy: d.userId, auto: false, pickedAt: new Date(hub.clock.now),
  });
  const userOf = (team: string) => data.users[data.teamIds.indexOf(team)];

  // a pick before the draft is live
  await pickFor(u2, 1, pool[0], t2);
  w.settle();
  assert.match(lastRejection(u2).detail, /not live/);
  note(`u2 picks before the draft starts: refused ("${lastRejection(u2).detail}"), rolled back on the device`);
  assert.equal(rows(u2, `SELECT COUNT(*) n FROM draft_pick`)[0].n, 0);

  // only the commissioner starts it
  await u2.db.update(s.draft).set({ status: "live" }).where(eq(s.draft.id, data.leagueId));
  w.settle();
  assert.match(lastRejection(u2).detail, /only the commissioner/);
  note(`u2 tries to start the draft: refused ("${lastRejection(u2).detail}")`);
  tick();
  await u1.db.update(s.draft).set({ status: "live" }).where(eq(s.draft.id, data.leagueId));
  w.settle();
  assert.equal(draftDoc().status, "live");
  assert.equal(draftDoc().pick_deadline_at, hub.clock.now + 90_000, "the hub stamped the first deadline with its own clock: the client only said `live`");
  assert.equal(rows(u3, `SELECT status FROM draft`)[0].status, "live");
  note("the commissioner starts the draft; every device sees it live");

  // snake order: t1 t2 t3 t4 | t4 t3 t2 t1 | t1 t2 t3 t4
  const order = Array.from({ length: 12 }, (_, i) => teamOnClock(data.teamIds, i + 1));
  assert.deepEqual(order.slice(0, 8), [t1, t2, t3, t4, t4, t3, t2, t1]);

  // pick 1: t1 on the clock
  tick(); await pickFor(u1, 1, pool[0]); w.settle();
  assert.equal(draftDoc().current_pick, 2);
  assert.ok(draftDoc().pick_deadline_at > hub.clock.now, "the server restarted the pick clock");
  assert.deepEqual(rows(u3, `SELECT team_id, acquired_via FROM roster_entry WHERE player_id = ?`, [pool[0]]), [{ team_id: t1, acquired_via: "draft" }]);
  note(`pick 1 by ${t1}: the hub added the roster entry, moved the clock to pick 2 and set its deadline; u3's device has all of it`);
  assert.equal(rows(u2, `SELECT picked_at FROM draft_pick WHERE overall = 1`)[0].picked_at, hub.clock.now, "picked_at is the server's clock, whatever the device sent");

  // out of turn: pick 2 is t2's
  tick(); await pickFor(u3, 2, pool[1], t3); w.settle();
  assert.match(lastRejection(u3).detail, /not on the clock/);
  note(`u3 picks for ${t3} on ${t2}'s turn: refused ("${lastRejection(u3).detail}")`);
  // someone else's team
  await pickFor(u3, 2, pool[1], t2); w.settle();
  assert.match(lastRejection(u3).detail, /not your team/);
  note(`u3 picks for ${t2}: refused ("${lastRejection(u3).detail}")`);
  // the right pick, then a player who is already gone
  await pickFor(u2, 2, pool[1]); w.settle();
  await assert.rejects(() => pickFor(u3, 3, pool[0]), (e: any) => /UNIQUE constraint failed: draft_pick.draft_id, draft_pick.player_id/.test(e.cause?.message)); // Drizzle wraps the SQLite error in `cause`
  assert.equal(u3.replica.pendingBatches(), 0, "nothing was queued");
  note(`u3 picks ${pool[0]} who ${t1} already took: the device's own copy of the UNIQUE constraint refuses at once, nothing is queued or sent`);
  await pickFor(u3, 3, pool[2]); w.settle();
  await pickFor(u4, 4, pool[3]); w.settle();
  // finish the draft: commissioner picks for whoever is on the clock (offline draft): allowed for the commissioner only
  for (let o = 5; o <= 12; o++) { tick(); await pickFor(u1, o, pool[o - 1], order[o - 1]); w.settle(); }
  assert.equal(draftDoc().status, "complete");
  assert.equal(hub.db.all<any>(`SELECT status FROM league`)[0].status, "inseason");
  assert.equal(hub.db.all<any>(`SELECT COUNT(*) n FROM roster_entry`)[0].n, 12);
  assert.equal(hub.db.all<any>(`SELECT COUNT(*) n FROM "transaction" WHERE kind = 'draft_complete'`)[0].n, 1);
  assert.equal(rows(u4, `SELECT status FROM league`)[0].status, "inseason");
  note("pick 12 completes the draft: the hub closed it, moved the league to inseason and logged draft_complete; all devices agree");
  for (const d of [u1, u2, u3, u4]) assert.equal(rows(d, `SELECT COUNT(*) n FROM roster_entry`)[0].n, 12);

  // ---- 3 ---------------------------------------------------------------------------------------------------------------------------
  step("Bench and start");
  const mine = (d: Device) => rows<any>(d, `SELECT id, player_id, slot FROM roster_entry WHERE team_id = ? ORDER BY player_id`, [data.teamIds[data.users.indexOf(d.userId)]]);
  const u2phone = w.device("u2", "phone");
  const posOf = new Map(data.rows.filter((r) => r.t === "player").map((r) => [r.row.id as string, r.row.position as string]));
  // lineup moves must fit the position (a WR starts at WR or FLEX, a DEF at DEF): pick u2's players by position
  const p2a = mine(u2).find((x) => posOf.get(x.player_id) === "WR")!, p2b = mine(u2).find((x) => posOf.get(x.player_id) === "DEF")!;
  tick();
  await (u2.db.update(s.rosterEntry).set({ slot: "FLEX" }).where(eq(s.rosterEntry.id, p2a.id)));
  assert.equal(rows(u2, `SELECT slot FROM roster_entry WHERE id = ?`, [p2a.id])[0].slot, "FLEX", "optimistic: the device shows it before the hub answers");
  w.settle();
  assert.equal(rows(u2phone, `SELECT slot FROM roster_entry WHERE id = ?`, [p2a.id])[0].slot, "FLEX");
  assert.equal(rows(u3, `SELECT slot FROM roster_entry WHERE id = ?`, [p2a.id])[0].slot, "FLEX");
  note(`u2 starts ${p2a.player_id} in FLEX on the laptop: the phone and the other managers see it`);

  // two devices, same player, at once: last write wins (one person; a slot is not a contested resource)
  u2.offline(); u2phone.offline();
  await (u2.db.update(s.rosterEntry).set({ slot: "BN" }).where(eq(s.rosterEntry.id, p2a.id)));
  tick(); await (u2phone.db.update(s.rosterEntry).set({ slot: "WR1" }).where(eq(s.rosterEntry.id, p2a.id)));
  u2phone.connect(); w.settle(); u2.connect(); w.settle();
  assert.equal(hub.db.all<any>(`SELECT slot FROM roster_entry WHERE id = ?`, [p2a.id])[0].slot, "BN", "the laptop's write arrived last and wins");
  assert.equal(rows(u2phone, `SELECT slot FROM roster_entry WHERE id = ?`, [p2a.id])[0].slot, "BN");
  note("laptop and phone moved the same player offline; both writes applied in arrival order (roster_entry is last-write-wins), no conflict");

  // someone else's player
  const before = hub.db.all<any>(`SELECT slot FROM roster_entry WHERE id = ?`, [p2b.id])[0].slot;
  await (u4.db.update(s.rosterEntry).set({ slot: "FLEX" }).where(eq(s.rosterEntry.id, p2b.id)));
  w.settle();
  assert.match(lastRejection(u4).detail, /not your team/);
  assert.equal(hub.db.all<any>(`SELECT slot FROM roster_entry WHERE id = ?`, [p2b.id])[0].slot, before);
  assert.equal(rows(u4, `SELECT slot FROM roster_entry WHERE id = ?`, [p2b.id])[0].slot, before, "and rolled back on u4's device");
  note(`u4 moves u2's player: refused ("${lastRejection(u4).detail}"), rolled back`);
  // only the slot is editable
  await (u2.db.update(s.rosterEntry).set({ teamId: t3 } as any).where(eq(s.rosterEntry.id, p2b.id)));
  w.settle();
  assert.match(lastRejection(u2).detail, /only the lineup slot/);
  note(`u2 tries to give a player to ${t3}: refused ("${lastRejection(u2).detail}")`);

  // commissioner moves another team's player: allowed, and the feed says so
  tick(); await (u1.db.update(s.rosterEntry).set({ slot: "DEF" }).where(eq(s.rosterEntry.id, p2b.id)));
  w.settle();
  assert.equal(hub.db.all<any>(`SELECT slot FROM roster_entry WHERE id = ?`, [p2b.id])[0].slot, "DEF");
  const feed = rows<any>(u3, `SELECT kind, team_id, by_user_id FROM "transaction" WHERE kind = 'lineup_commish'`);
  assert.deepEqual(feed, [{ kind: "lineup_commish", team_id: t2, by_user_id: commish }]);
  note("the commissioner moves u2's player: allowed; the hub wrote a lineup_commish activity row everyone can see");

  // a locked player (the server's scoring job wrote the lock when the game kicked off)
  hub.core.ingestRows({ key: "lock1", rows: [{ t: "lineup_lock", row: { id: `${t2}:g1:${p2a.player_id}`, league_id: data.leagueId, team_id: t2, player_id: p2a.player_id, game_id: "g1", period: 1, slot: "BN", locked_at: hub.clock.now } }] });
  w.settle();
  await (u2.db.update(s.rosterEntry).set({ slot: "FLEX" }).where(eq(s.rosterEntry.id, p2a.id)));
  w.settle();
  assert.match(lastRejection(u2).detail, /game has started/);
  assert.equal(rows(u2, `SELECT slot FROM roster_entry WHERE id = ?`, [p2a.id])[0].slot, "BN");
  note(`u2 moves ${p2a.player_id} after kickoff: refused ("${lastRejection(u2).detail}")`);

  // ---- 4 ---------------------------------------------------------------------------------------------------------------------------
  step("Two managers, one free agent; a trade accepted and withdrawn at once");
  const fa = pool[20];
  u3.offline(); u4.offline();
  const grab = (d: Device) => d.db.insert(s.rosterEntry).values({ id: `fa-${d.userId}-${fa}`, leagueId: data.leagueId, teamId: data.teamIds[data.users.indexOf(d.userId)], playerId: fa, slot: "BN", acquiredVia: "free_agent", acquiredAt: new Date(hub.clock.now) });
  tick(); await (grab(u3)); tick(); await (grab(u4));
  assert.equal(rows(u4, `SELECT COUNT(*) n FROM roster_entry WHERE player_id = ?`, [fa])[0].n, 1, "each device shows its own add while offline");
  u3.connect(); w.settle();
  u4.connect(); w.settle();
  assert.deepEqual(hub.db.all<any>(`SELECT team_id FROM roster_entry WHERE player_id = ?`, [fa]).map((r) => r.team_id), [t3], "first to arrive owns him");
  assert.equal(lastRejection(u4).reason, "unique");
  assert.equal(rows(u4, `SELECT COUNT(*) n FROM roster_entry WHERE player_id = ?`, [fa])[0].n, 1);
  assert.equal(rows(u4, `SELECT team_id FROM roster_entry WHERE player_id = ?`, [fa])[0].team_id, t3, "u4's device now shows who owns him");
  note(`u3 and u4 both add ${fa} while offline: u3 reached the hub first and owns him; u4's add is refused (${lastRejection(u4).reason}), u4's device rolls back and shows ${t3} as the owner`);

  // trade: u2 proposes to u3 (a trade and its items are one batch)
  const tid = "trade-1";
  tick();
  await (u2.db.batch([
    u2.db.insert(s.trade).values({ id: tid, leagueId: data.leagueId, proposerTeamId: t2, receiverTeamId: t3, status: "proposed", note: "swap", proposerDrops: [], receiverDrops: [], proposedBy: "u2", createdAt: new Date(hub.clock.now), expiresAt: new Date(hub.clock.now + 86_400_000) }),
    u2.db.insert(s.tradeItem).values({ id: `${tid}:1`, tradeId: tid, leagueId: data.leagueId, fromTeamId: t2, toTeamId: t3, playerId: p2a.player_id }),
  ]));
  w.settle();
  assert.equal(hub.db.all<any>(`SELECT COUNT(*) n FROM trade_item WHERE trade_id = ?`, [tid])[0].n, 1, JSON.stringify(u2.rejected.slice(-1)));
  assert.equal(rows(u3, `SELECT status FROM trade`)[0].status, "proposed");
  note("u2 proposes a trade (trade + item in one atomic batch); u3 sees it");
  u2.offline(); u3.offline();
  await (u3.db.update(s.trade).set({ status: "review", respondedAt: new Date(hub.clock.now) }).where(eq(s.trade.id, tid)));
  tick(); await (u2.db.update(s.trade).set({ status: "canceled" }).where(eq(s.trade.id, tid)));
  u3.connect(); w.settle();
  u2.connect(); w.settle();
  assert.equal(hub.db.all<any>(`SELECT status FROM trade WHERE id = ?`, [tid])[0].status, "review");
  assert.equal(lastRejection(u2).reason, "stale_base");
  assert.equal(rows(u2, `SELECT status FROM trade WHERE id = ?`, [tid])[0].status, "review", "u2's device shows the real state");
  note(`u3 accepts while u2 withdraws, both offline: u3 arrived first; u2's withdrawal is refused (${lastRejection(u2).reason}: the trade moved since u2 last saw it)`);

  // ---- 5 ---------------------------------------------------------------------------------------------------------------------------
  step("Offline on a plane");
  const p4a = mine(u4).find((x) => posOf.get(x.player_id) === "DEF")!, p4b = mine(u4).find((x) => posOf.get(x.player_id) === "WR")!;
  const sawSeq = u4.replica.lastSeq;
  u4.offline();
  tick();
  await (u4.db.update(s.rosterEntry).set({ slot: "DEF" }).where(eq(s.rosterEntry.id, p4a.id)));
  await (u4.db.insert(s.waiverClaim).values({ id: "claim-u4-1", leagueId: data.leagueId, teamId: t4, addPlayerId: pool[30], dropPlayerId: p4b.player_id, bid: 12, rank: 1, status: "pending", createdAt: new Date(hub.clock.now) }));
  await (u4.db.update(s.rosterEntry).set({ slot: "WR1" }).where(eq(s.rosterEntry.id, p4b.id)));
  assert.equal(u4.replica.pendingBatches(), 3);
  assert.deepEqual(rows(u4, `SELECT slot FROM roster_entry WHERE id IN (?, ?) ORDER BY id`, [p4a.id, p4b.id]).map((r: any) => r.slot).sort(), ["DEF", "WR1"]);
  note(`u4 is offline: 3 changes made and shown at once, ${u4.replica.pendingBatches()} batches queued`);
  // meanwhile the world moves: the commissioner renames the league, the scoring job locks p4b, the hub moves on
  tick(); await (u1.db.update(s.league).set({ name: "Renamed by the commissioner", updatedAt: new Date(hub.clock.now) }).where(eq(s.league.id, data.leagueId)));
  hub.core.ingestRows({ key: "lock2", rows: [{ t: "lineup_lock", row: { id: `${t4}:g2:${p4b.player_id}`, league_id: data.leagueId, team_id: t4, player_id: p4b.player_id, game_id: "g2", period: 1, slot: "BN", locked_at: hub.clock.now } }] });
  pumpAll(...w.devices.map((d) => d.net));
  assert.ok(hub.core.head() > sawSeq!);
  u4.connect(); w.settle();
  assert.equal(u4.replica.pendingBatches(), 0);
  assert.equal(hub.db.all<any>(`SELECT slot FROM roster_entry WHERE id = ?`, [p4a.id])[0].slot, "DEF", "the first edit landed");
  assert.equal(hub.db.all<any>(`SELECT COUNT(*) n FROM waiver_claim WHERE id = 'claim-u4-1'`)[0].n, 1, "the claim landed");
  assert.notEqual(hub.db.all<any>(`SELECT slot FROM roster_entry WHERE id = ?`, [p4b.id])[0].slot, "WR1", "the edit to the locked player was refused");
  assert.match(lastRejection(u4).detail, /game has started/);
  assert.equal(rows(u4, `SELECT name FROM league`)[0].name, "Renamed by the commissioner");
  note(`u4 lands: the plan's first two changes applied, the third (${p4b.player_id} locked at kickoff meanwhile) was refused ("${lastRejection(u4).detail}") and rolled back; u4 also received the league rename`);

  // ---- 6 ---------------------------------------------------------------------------------------------------------------------------
  step("The commissioner reviews the conflict log");
  const log1 = rows<any>(u1, `SELECT id, user_id, tbl, pk, reason, detail, status FROM dd_conflict ORDER BY arrived_seq`);
  const byUser = (u: string) => log1.filter((c) => c.user_id === u).length;
  note(`u1 sees ${log1.length} entries: ${["u2", "u3", "u4"].map((u) => `${u}:${byUser(u)}`).join(" ")}`);
  assert.ok(log1.length >= 10, "every refusal above was logged");
  assert.ok(log1.some((c) => c.reason === "stale_base" && c.tbl === "trade"), "the trade conflict is there");
  assert.ok(log1.some((c) => c.reason === "unique" && c.tbl === "roster_entry"), "the free agent conflict is there");
  const mineU3 = rows<any>(u3, `SELECT user_id FROM dd_conflict`);
  assert.ok(mineU3.length > 0 && mineU3.every((c) => c.user_id === "u3"), "u3 sees only u3's entries");
  const tradeConflict = log1.find((c) => c.reason === "stale_base")!;
  const full = rows<any>(u1, `SELECT attempted, "current", base_v, current_v FROM dd_conflict WHERE id = ?`, [tradeConflict.id])[0];
  assert.equal(JSON.parse(full.attempted)[0].set.status, "canceled");
  assert.equal(JSON.parse(full.current).status, "review");
  assert.ok(full.current_v > full.base_v);
  note(`the trade conflict: u2 tried status=canceled on version ${full.base_v}, the trade was already at version ${full.current_v} with status=${JSON.parse(full.current).status}`);
  tick(); await (u1.scope.execute(`UPDATE dd_conflict SET status = 'resolved', resolved_by = 'u1', resolved_at = ?, note = 'told u2' WHERE id = ?`, [hub.clock.now, tradeConflict.id]));
  w.settle();
  assert.equal(rows(u2, `SELECT status FROM dd_conflict WHERE id = ?`, [tradeConflict.id])[0].status, "resolved", "u2 sees it resolved");
  note("the commissioner marks it resolved; u2's device shows that, nobody else's entries leaked");
  // a manager cannot resolve their own entry
  const own = rows<any>(u3, `SELECT id FROM dd_conflict WHERE status = 'open' LIMIT 1`)[0];
  await u3.scope.execute(`UPDATE dd_conflict SET status = 'resolved' WHERE id = ?`, [own.id]);
  w.settle();
  assert.match(lastRejection(u3).detail, /only an admin/);
  assert.equal(hub.db.all<any>(`SELECT status FROM dd_conflict WHERE id = ?`, [own.id])[0].status, "open");
  note(`u3 tries to resolve their own entry: refused ("${lastRejection(u3).detail}")`);
  return { world: w, steps };
}

if (import.meta.main) {
  const { steps } = await runScenario(console.log);
  console.log(`\n${steps.length} steps, all assertions held`);
}
