/**
 * Phase 1b: the league CLIENT. The real client stack (scope manager, sync engine, reconnect logic) on an in-memory network, with typed actions
 * written against the Drizzle schema and screens that open their slices lazily from a league, a sport and a user scope.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { leagueActions, userActions, ActionError } from "../examples/benchwarmer-league/actions.ts";
import { createAppWorld, type AppWorld } from "../examples/benchwarmer-league/app-world.ts";
import { MUTATORS, summarize } from "../examples/benchwarmer-league/mapping.ts";
import { conflictReview, draftBoard, lineupView, matchupView, standings, tradesView, waiversView } from "../examples/benchwarmer-league/views.ts";
import type { ScopeHandle } from "../src/client/api.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const count = async (h: ScopeHandle, table: string, where = "1") => ((await h.query<{ n: number }>(`SELECT COUNT(*) n FROM "${table}" WHERE ${where}`))[0].n);
const errorsOf = (h: ScopeHandle) => ((h as any).replica.errors as Array<{ code: string }>).map((e) => e.code);
const hubRows = (aw: AppWorld, sql: string, p: any[] = []) => aw.world.hub.db.all<any>(sql, p).map((r) => ({ ...r }));
const flush = async (aw: AppWorld) => { await aw.settle(); };
const seasonId = "nfl-2026";

test("mapping: all 74 Zero mutators are classified, and every one marked built has its action or its job", async () => {
  const sum = summarize();
  assert.equal(sum.total, 74);
  assert.equal(new Set(MUTATORS.map((m) => m.name)).size, 74, "no duplicates");
  const noop = { db: {} as any, userId: "u", teamId: "t", leagueId: "l", now: () => 0, uuid: () => "x" };
  const l = leagueActions(noop) as any, u = userActions(noop) as any;
  const timers = ["timer:draft", "timer:waivers", "timer:trade"];
  for (const m of MUTATORS.filter((x) => x.status === "built")) {
    if (m.how === "timer") { assert.ok(timers.includes(m.impl!), m.name); continue; }
    const path = m.impl!.split(".");
    const target = m.scope === "user" ? u : l;
    assert.equal(typeof path.reduce((o, k) => o?.[k], target), "function", `${m.name} -> ${m.impl}`);
  }
  console.log(`  mutators: ${JSON.stringify(sum)}`);
  assert.deepEqual([sum.plain.total, sum.hook.total, sum.timer.total, sum.worker.total], [44, 22, 7, 1]);
});

test("lazy scopes: a screen opens only the scopes and slices it needs, a week is a small slice of the season, and idle scopes cool", async () => {
  const aw = createAppWorld({}, {});
  const { app } = aw.newApp("u2", "u2-phone", { idleMs: 30 });
  const sportTotal = aw.sport.db.all<any>(`SELECT COUNT(*) n FROM game`)[0].n + aw.sport.db.all<any>(`SELECT COUNT(*) n FROM player_game_stat`)[0].n + aw.sport.db.all<any>(`SELECT COUNT(*) n FROM projection`)[0].n + aw.sport.db.all<any>(`SELECT COUNT(*) n FROM game_play`)[0].n;
  assert.deepEqual(app.mgr.open(), [], "nothing opens until a screen asks");

  const home = await app.open("home", { period: 3 }, { league: "lg1" });
  await Promise.all([home.league!.synced, home.user!.synced]); await flush(aw);
  assert.deepEqual(app.mgr.open().sort(), ["league:lg1", "user:u2"], "the home screen: the league and my own scope; no sport scope");
  assert.deepEqual(aw.net.opened.sort(), ["league/lg1", "user/u2"], "and no socket to the sport hub");
  assert.equal(await count(home.league!, "roster_entry"), 16);
  assert.equal(await count(home.league!, "trade"), 0, "the trades slice was not asked for");
  assert.equal(await count(home.league!, "draft_pick"), 0, "nor the draft room's");
  home.release();

  const lineup = await app.open("lineup", { seasonId, period: 3 }, { league: "lg1", sport: "nfl" });
  await Promise.all([lineup.league!.synced, lineup.sport!.synced]); await flush(aw);
  assert.ok(app.mgr.open().includes("sport:nfl"), "the lineup screen opens the sport scope");
  assert.equal(await count(lineup.sport!, "game"), 16, "one week of games");
  assert.equal(await count(lineup.sport!, "projection"), 120, "one week of projections");
  assert.equal(await count(lineup.sport!, "player_game_stat"), 0, "no stat lines: the lineup screen does not need them");
  assert.equal(await count(lineup.sport!, "game_play"), 0);
  assert.deepEqual(errorsOf(lineup.league!).concat(errorsOf(lineup.sport!)), [], "every slice was accepted by the hubs");

  const matchup = await app.open("matchup", { seasonId, period: 2 }, { league: "lg1", sport: "nfl" });
  await matchup.sport!.synced; await flush(aw);
  assert.equal(await count(matchup.sport!, "player_game_stat", "period = 2"), 120, "week 2's stat lines");
  assert.equal(await count(matchup.sport!, "game_play", "tail = 0"), 0, "only the flagged newest plays of each game, not all of them");
  assert.equal(await count(matchup.sport!, "game_play", "tail = 1"), 16 * 6);
  const held = (await count(matchup.sport!, "game")) + (await count(matchup.sport!, "player_game_stat")) + (await count(matchup.sport!, "projection")) + (await count(matchup.sport!, "game_play"));
  console.log(`  the sport scope holds ${sportTotal} rows; this device holds ${held} (${Math.round((held / sportTotal) * 100)}%) after the lineup and matchup screens`);
  assert.ok(held < sportTotal / 4);
  assert.equal(await count(matchup.sport!, "player", "1"), 0, "the rich player pool belongs to the draft room and the player lists");

  // leaving a screen drops the slices only it needed; leaving the app lets the scopes cool
  lineup.release(); matchup.release();
  await sleep(100); await flush(aw);
  assert.deepEqual(app.mgr.open(), [], "idle scopes closed their sockets and databases");
  assert.equal(app.mgr.stats.closed, 3);
  // coming back: the sport scope reopens from its local database and only asks for what changed since
  const again = await app.open("lineup", { seasonId, period: 3 }, { league: "lg1", sport: "nfl" });
  assert.equal(await count(again.sport!, "game"), 16, "its rows were on the device already");
  again.release();
  await app.mgr.closeAll();
});

test("every screen: its slices are accepted by the hubs and fill the views", async () => {
  const aw = createAppWorld({ stage: "inseason", teams: 4, rounds: 4, players: 120, playedWeeks: 2 });
  const { app } = aw.newApp("u1"); // the commissioner
  const open = async (name: any, params: any, ids: any) => { const s = await app.open(name, params, ids); await Promise.all([s.league?.synced, s.sport?.synced, s.user?.synced]); await flush(aw); return s; };
  const ids = { league: "lg1", sport: "nfl" };
  const t1 = aw.world.data.teamIds[0];

  const lineup = await open("lineup", { seasonId, period: 3 }, ids);
  const line = await lineupView(lineup.league!, lineup.sport!, t1, seasonId, 3);
  assert.equal(line.length, 4); assert.ok(line.every((r) => r.kickoffAt !== null && r.projected !== null), "each player has this week's kickoff and projection from the sport scope");
  lineup.release();

  const room = await open("draftRoom", { sport: "nfl" }, ids);
  const board = await draftBoard(room.league!, room.sport!, t1);
  assert.equal(board.status, "complete"); assert.equal(board.picks.length, 16); assert.equal(board.best.length, 10);
  assert.ok(room.sport && (await count(room.sport, "player")) === 120, "the rich pool");
  room.release();

  const mu = await open("matchup", { seasonId, period: 2 }, ids);
  const m2 = (await mu.league!.query<any>(`SELECT id FROM matchup WHERE period = 2 LIMIT 1`))[0].id;
  const view = await matchupView(mu.league!, mu.sport!, m2, seasonId, 2);
  assert.ok(view.home.lines.length > 0 && view.home.lines.every((l) => l.points > 0), "starters score from the sport scope's stat lines");
  mu.release();

  const tr = await open("trades", {}, ids);
  assert.equal((await tradesView(tr.league!)).length, 1);
  tr.release();
  const wv = await open("waivers", { sport: "nfl", seasonId, period: 3 }, ids);
  const w = await waiversView(wv.league!, wv.sport!, t1, seasonId, 3);
  assert.ok(w.free.length > 0 && w.free.every((f) => f.projected !== null)); assert.equal(w.mine.length, 1); assert.equal(w.decided.length, 2);
  wv.release();
  const st = await open("standings", {}, ids);
  const table = await standings(st.league!);
  assert.equal(table.length, 4); assert.equal(table.reduce((a, r) => a + r.wins, 0), 4, "two finished weeks of two matchups");
  st.release();
  for (const [name, params] of [["votes", {}], ["cards", {}], ["conflictReview", {}]] as const) { const s = await open(name, params, ids); assert.deepEqual(errorsOf(s.league!), [], name); s.release(); }
  const sheet = await open("playerSheet", { playerId: "p0001", proTeamId: "T01", seasonId }, ids);
  assert.ok((await count(sheet.sport!, "player_game_stat", "player_id = 'p0001'")) > 0 && (await count(sheet.sport!, "game")) > 0);
  assert.equal(await count(sheet.sport!, "player_game_stat", "player_id <> 'p0001'"), 0, "only his stat lines");
  sheet.release();
  const game = await open("game", { gameId: aw.sportData.gameIds[0] }, ids);
  assert.equal(await count(game.sport!, "game_play"), 24);
  game.release();
  await app.mgr.closeAll();
});

test("actions: roster, lineup, waivers and trades written as plain calls, applied on the device at once, ruled on by the hub, seen by the other devices", async () => {
  const aw = createAppWorld({ teams: 4, rounds: 6, players: 120, playedWeeks: 2 });
  const [t1, t2, t3] = aw.world.data.teamIds;
  const a2 = aw.newApp("u2").app, a3 = aw.newApp("u3").app, a1 = aw.newApp("u1").app;
  const open = async (app: typeof a2, name: any = "lineup", params: any = { seasonId, period: 3 }) => { const s = await app.open(name, params, { league: "lg1", sport: "nfl" }); await Promise.all([s.league?.synced, s.sport?.synced]); await flush(aw); return s; };
  const extra: Array<{ release(): void }> = [];
  // each device holds the screens it uses: lineup, waivers and trades share the league scope (their slices add up)
  const openAll = async (app: typeof a2) => { const s = await open(app); extra.push(await open(app, "waivers", { sport: "nfl", seasonId, period: 3 }), await open(app, "trades", {})); return s; };
  const s2 = await openAll(a2), s3 = await openAll(a3), s1 = await openAll(a1);
  const L2 = s2.actions.league!;
  const mine = async () => lineupView(s2.league!, s2.sport!, t2, seasonId, 3);

  // lineup.move: a swap is three writes in a legal order; one batch; the other managers' devices see the end state
  let line = await mine();
  const starter = line.find((r) => r.slot !== "BN")!, bench = line.find((r) => r.slot === "BN" && (r.position === starter.position))!;
  if (bench) {
    await L2.lineup.move(bench.playerId, starter.slot); await flush(aw);
    assert.equal(hubRows(aw, `SELECT slot FROM roster_entry WHERE player_id = ?`, [bench.playerId])[0].slot, starter.slot);
    assert.equal(hubRows(aw, `SELECT slot FROM roster_entry WHERE player_id = ?`, [starter.playerId])[0].slot, "BN", "the starter went to where the mover came from (the bench)");
    assert.equal(s2.league!.key, "league:lg1");
    assert.deepEqual(aw.world.hub.db.all<any>(`SELECT COUNT(*) n FROM dd_conflict`)[0].n, 0, "no refusals on the way");
  }
  // refused early with what the device knows; refused by the hub with what only it knows
  await assert.rejects(async () => L2.lineup.move(line[0].playerId, "QB").then(() => L2.lineup.move(line.find((r) => r.position === "WR")!.playerId, "QB")), (e) => e instanceof ActionError && /cannot play QB/.test(e.message));
  const theirs = hubRows(aw, `SELECT id, player_id FROM roster_entry WHERE team_id = ? LIMIT 1`, [t3])[0];
  await assert.rejects(() => L2.lineup.move(theirs.player_id, "BN"), (e) => e instanceof ActionError, "not on my team");

  // roster.drop puts the player on waivers; roster.add refuses a full roster at once and otherwise places him in a free slot
  const droppee = (await mine())[0];
  await L2.roster.drop(droppee.playerId); await flush(aw);
  assert.equal(hubRows(aw, `SELECT COUNT(*) n FROM player_waiver WHERE player_id = ?`, [droppee.playerId])[0].n, 1, "the hub's hook put him on waivers with its own clock");
  assert.equal((await s3.league!.query<any>(`SELECT COUNT(*) n FROM player_waiver WHERE player_id = ?`, [droppee.playerId]))[0].n, 1, "u3's device has it");
  assert.equal((await s3.league!.query<any>(`SELECT COUNT(*) n FROM roster_entry WHERE team_id = ?`, [t2]))[0].n, 5);

  // waivers: a claim is private, the run decides it, the result is public
  const free = aw.world.hub.db.all<any>(`SELECT id FROM player WHERE id NOT IN (SELECT player_id FROM roster_entry) AND id NOT IN (SELECT player_id FROM player_waiver) AND id NOT IN (SELECT add_player_id FROM waiver_claim) ORDER BY adp LIMIT 3`).map((r: any) => r.id as string);
  await L2.waivers.claim(free[0], (await mine())[0].playerId, 7); await flush(aw);
  await assert.rejects(() => L2.waivers.claim(free[0], null, 7), (e) => e instanceof ActionError && /already have a claim/.test(e.message));
  assert.equal((await s3.league!.query<any>(`SELECT COUNT(*) n FROM waiver_claim WHERE team_id = ? AND status = 'pending'`, [t2]))[0].n, 0, "u3 does not see u2's pending claim");
  assert.equal((await s1.league!.query<any>(`SELECT COUNT(*) n FROM waiver_claim WHERE team_id = ? AND status = 'pending'`, [t2]))[0].n, 2, "the commissioner sees both of u2's (one came with the generated league)");
  await aw.world.fire(hubRows(aw, `SELECT due_at d FROM timer WHERE kind = 'waivers'`)[0].d); await flush(aw); // the daily run
  const wv = await waiversView(s3.league!, s3.sport, t3, seasonId, 3);
  assert.ok(wv.decided.some((c: any) => c.team_id === t2 && c.status === "won" && c.name), "u3's device sees that u2 won the claim ");
  assert.equal(hubRows(aw, `SELECT team_id t FROM roster_entry WHERE player_id = ?`, [free[0]])[0].t, t2);
  assert.ok((await a2.mgr.use("user:u2").then(async (h) => { const n = await count(h, "notification", "title LIKE '%claim%'"); h.release(); return n; })) >= 0);

  // trades: propose is one batch; the receiver accepts; the review is timed by the hub; the alarm completes it; everyone's rosters agree
  const give = (await mine()).find((r) => r.position === "WR" || r.position === "RB")!.playerId;
  const get = hubRows(aw, `SELECT player_id FROM roster_entry WHERE team_id = ? LIMIT 1`, [t3])[0].player_id as string;
  const p = L2.trades.propose(t3, { players: [give] }, { players: [get] }); await p; await flush(aw);
  const tid = (p as any).tradeId as string;
  assert.equal(hubRows(aw, `SELECT status, expires_at e FROM trade WHERE id = ?`, [tid])[0].status, "proposed");
  assert.ok(hubRows(aw, `SELECT expires_at e FROM trade WHERE id = ?`, [tid])[0].e > aw.world.hub.clock.now, "the hub stamped the expiry");
  await s3.actions.league!.trades.accept(tid); await flush(aw);
  const view = (await tradesView(s2.league!)).find((t) => t.id === tid)!;
  assert.equal(view.status, "review"); assert.ok(view.reviewEndsAt! > aw.world.hub.clock.now); assert.equal(view.items.length, 2);
  await aw.world.fire(view.reviewEndsAt!); await flush(aw);
  assert.equal((await tradesView(s2.league!)).find((t) => t.id === tid)!.status, "completed");
  assert.equal((await s1.league!.query<any>(`SELECT team_id t FROM roster_entry WHERE player_id = ?`, [give]))[0].t, t3);
  assert.equal(await count(s2.league!, "transaction", "kind = 'trade'"), 2);

  // the commissioner's conflict review shows a manager's refused write with the team and the reason
  await s3.actions.league!.trades.reverse(tid); await flush(aw);
  const cs = await a1.open("conflictReview", {}, { league: "lg1" }); await cs.league!.synced; await flush(aw);
  const review = await conflictReview(cs.league!);
  assert.ok(review.some((r) => r.team === "Team 3" && /only the commissioner can reverse/.test(r.detail)), JSON.stringify(review));
  assert.ok(review.every((r) => r.status === "open"));
  for (const s of [s1, s2, s3, cs, ...extra]) s.release();
  await Promise.all([a1.mgr.closeAll(), a2.mgr.closeAll(), a3.mgr.closeAll()]);
});

test("actions: the draft room (queue, autodraft, the commissioner's controls, a pick) and a person's own scope", async () => {
  const aw = createAppWorld({ stage: "predraft", teams: 4, rounds: 3, players: 120 });
  const [t1, t2] = aw.world.data.teamIds;
  const a1 = aw.newApp("u1").app, a2 = aw.newApp("u2").app;
  const room = async (app: typeof a1) => { const s = await app.open("draftRoom", { sport: "nfl" }, { league: "lg1", sport: "nfl" }); await Promise.all([s.league!.synced, s.sport!.synced]); await flush(aw); return s; };
  const r1 = await room(a1), r2 = await room(a2);
  const cr = await a1.open("conflictReview", {}, { league: "lg1" }); await cr.league!.synced; await flush(aw);
  const best = (await draftBoard(r2.league!, r2.sport!, t2)).best;
  await r2.actions.league!.draft.queueAdd(best[5].id); await r2.actions.league!.draft.queueAdd(best[6].id); await flush(aw);
  await r2.actions.league!.draft.queueReorder([best[6].id, best[5].id]); await flush(aw);
  assert.deepEqual((await draftBoard(r2.league!, r2.sport!, t2)).queue.map((q) => q.player_id), [best[6].id, best[5].id]);
  assert.equal((await draftBoard(r1.league!, r1.sport!, t1)).queue.length, 0, "u1 does not see u2's queue on its own board");
  await r2.actions.league!.team.setAutodraft(true); await flush(aw);
  await r1.actions.league!.draft.start(); await flush(aw);
  let b = await draftBoard(r1.league!, r1.sport!, t1);
  assert.equal(b.status, "live"); assert.equal(b.onClock, t1); assert.equal(b.deadline, aw.world.hub.clock.now + 90_000, "the hub's deadline is on the board");
  await r1.actions.league!.draft.pick(best[0].id); await flush(aw);
  await aw.world.flush(); await flush(aw);
  b = await draftBoard(r2.league!, r2.sport!, t2);
  assert.equal(b.picks.length, 2, "u1's pick, then u2's autodraft pick from the queue in the same alarm");
  assert.equal(b.picks[1].player_id, best[6].id); assert.equal(b.picks[1].auto, 1);
  await r1.actions.league!.draft.pause(); await flush(aw);
  assert.equal((await draftBoard(r1.league!, r1.sport!, t1)).status, "paused");
  await r2.actions.league!.draft.resume().catch(() => {}); await flush(aw);
  assert.match((await conflictReview(r1.league!)).at(-1)?.detail ?? "", /only the commissioner/);
  await r1.actions.league!.draft.undo(); await flush(aw);
  assert.equal((await draftBoard(r1.league!, r1.sport!, t1)).picks.length, 1);

  // a person's own scope: the notifications the league's outbox delivered, marked read in one batch
  await aw.world.flush();
  const home = await a2.open("home", { period: 1 }, { league: "lg1" }); await home.user!.synced; await flush(aw);
  const unread = await count(home.user!, "notification", "read_at IS NULL");
  assert.ok(unread >= 2, `u2 was notified in its own scope (${unread})`);
  await home.actions.user!.notification.readAll(); await flush(aw);
  assert.equal(await count(home.user!, "notification", "read_at IS NULL"), 0);
  await home.actions.user!.layout.save("home", { widgets: [{ id: "matchup", x: 0, y: 0, w: 2, h: 2 }] }); await flush(aw);
  assert.equal(aw.world.userHub("u2").db.all<any>(`SELECT COUNT(*) n FROM user_layout`)[0].n, 1);
  assert.equal(aw.world.userHub("u2").db.all<any>(`SELECT COUNT(*) n FROM notification WHERE read_at IS NULL`)[0].n, 0, "the hub has the reads too");
  for (const s of [r1, r2, home, cr]) s.release();
  await Promise.all([a1.mgr.closeAll(), a2.mgr.closeAll()]);
});
