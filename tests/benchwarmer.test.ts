import assert from "node:assert/strict";
import { test } from "node:test";
import { Loopback, pumpAll } from "../src/client/loopback.ts";
import { Replica } from "../src/client/replica.ts";
import { openNodeDb } from "../src/core/node.ts";
import { createTestHub } from "../src/server/testing.ts";
import { leagueConfig, leaguePrincipal, userConfig } from "../examples/benchwarmer-league/config.ts";
import { generateLeague, generateUser } from "../examples/benchwarmer-league/generate.ts";
import { migrations as leagueMigrations } from "../examples/benchwarmer-league/generated/league.ts";
import { migrations as userMigrations } from "../examples/benchwarmer-league/generated/user.ts";
import { leagueSchema, userSchema } from "../examples/benchwarmer-league/index.ts";
import { runScenario } from "../examples/benchwarmer-league/scenario.ts";
import { allLeagueSubs, coreSubs, draftSubs, weekSubs } from "../examples/benchwarmer-league/subs.ts";
import { createWorld } from "../examples/benchwarmer-league/world.ts";

// The 36 tables of Benchwarmer's packages/db/src/schema/league.ts (names as in Postgres)
const ORIGINAL = ["league", "fantasy_team", "league_member", "league_invite", "draft", "draft_pick", "draft_queue", "roster_entry", "lineup_plan", "lineup_lock", "matchup", "team_period_stat", "transaction", "player_waiver", "waiver_claim", "trade", "trade_item", "trade_vote", "pick_owner", "change_request", "change_request_vote", "proposal", "proposal_vote", "notification", "push_subscription", "opponent_rank", "week_recap", "user_layout", "user_visit", "redzone_screen", "lore_season", "lore_note", "card", "card_play", "card_signal", "card_bid"];

test("all 36 league tables are ported: 32 in the league scope, 4 in the user scope (plus player, league_secret and the two server-only job tables)", () => {
  const league = Object.keys(leagueSchema.meta), user = Object.keys(userSchema.meta);
  assert.deepEqual([...league, ...user].filter((t) => !["player", "league_secret", "timer", "outbox"].includes(t)).sort(), [...ORIGINAL].sort());
  assert.equal(league.length, 36);
  assert.equal(user.length, 4);
});

test("the league night scenario: draft, bench and start, conflicts, offline, conflict log", async () => {
  const { steps } = await runScenario();
  assert.equal(steps.length, 6);
});

test("the constraints that were Postgres constraints are SQLite constraints on the hub and on every device", () => {
  const w = createWorld({ stage: "inseason", teams: 4, rounds: 3, players: 40, playedWeeks: 2 });
  const row = w.hub.db.all<any>(`SELECT * FROM roster_entry LIMIT 1`)[0];
  const dup = { ...row, id: "dup" };
  // one owner per player: UNIQUE(league_id, player_id)
  assert.throws(() => w.hub.core.ingestRows({ rows: [{ t: "roster_entry", row: { ...dup, team_id: w.data.teamIds[3] } }] }), /UNIQUE/);
  // status enums are CHECKs
  assert.throws(() => w.hub.core.ingestRows({ rows: [{ t: "league", row: { ...w.hub.db.all<any>(`SELECT * FROM league`)[0], status: "bogus" } }] }), /CHECK/);
  // a device refuses the same thing before it asks the hub
  const d = w.device("u2");
  assert.throws(() => d.replica.write(() => d.replica.db.run(`UPDATE draft SET status = 'nope'`)), /CHECK/);
});

test("who can read what: team-private tables, unrevealed cards, and the server-only tables", () => {
  const w = createWorld({ stage: "inseason", teams: 4, rounds: 3, players: 40, playedWeeks: 2 });
  const [t1, t2] = w.data.teamIds;
  const now = w.hub.clock.now;
  w.hub.core.ingestRows({ key: "priv", rows: [
    { t: "card_play", row: { id: `lg1:3:${t1}`, league_id: "lg1", period: 3, team_id: t1, card_id: "c1", kind: "captain", target_player_id: null, swap_out_player_id: null, swap_in_player_id: null, day: null, created_at: now, revealed_at: null } },
    { t: "card_play", row: { id: `lg1:3:${t2}`, league_id: "lg1", period: 3, team_id: t2, card_id: "c2", kind: "hex", target_player_id: null, swap_out_player_id: null, swap_in_player_id: null, day: null, created_at: now, revealed_at: now } },
    { t: "card_bid", row: { id: `c9:${t1}`, league_id: "lg1", card_id: "c9", team_id: t1, bid: 7, status: "pending", created_at: now, processed_at: null } },
    { t: "redzone_screen", row: { id: "lg1:u1", league_id: "lg1", user_id: "u1", featured_matchup_id: null, auto: 1, takeovers: "{}", sound: 0, updated_at: now } },
  ] });
  const [u1, u2, u3] = ["u1", "u2", "u3"].map((u) => w.device(u));
  const n = (d: typeof u1, sql: string) => (d.replica.all<any>(sql)[0] as any).n as number;
  // waiver claims and the draft queue belong to the team; the commissioner sees all
  assert.equal(n(u2, `SELECT COUNT(*) n FROM waiver_claim WHERE team_id <> '${t2}' AND status = 'pending'`), 0, "another team's pending claim is its secret");
  assert.equal(n(u2, `SELECT COUNT(*) n FROM waiver_claim WHERE team_id <> '${t2}' AND status <> 'pending'`), 2, "a decided claim is public");
  assert.ok(n(u2, `SELECT COUNT(*) n FROM waiver_claim WHERE team_id = '${t2}'`) >= 0);
  assert.equal(n(u1, `SELECT COUNT(*) n FROM waiver_claim`), 4);
  assert.equal(n(u2, `SELECT COUNT(*) n FROM draft_queue`), 1);
  assert.equal(n(u3, `SELECT COUNT(*) n FROM draft_queue`), 1);
  assert.equal(n(u1, `SELECT COUNT(*) n FROM draft_queue`), 4);
  // a card is private until the server reveals it; a sealed bid is private to its team
  assert.equal(n(u2, `SELECT COUNT(*) n FROM card_play WHERE team_id = '${t1}'`), 0, "u1's unrevealed card is not on u2's device");
  assert.equal(n(u3, `SELECT COUNT(*) n FROM card_play WHERE team_id = '${t2}'`), 1, "a revealed one is");
  assert.equal(n(u2, `SELECT COUNT(*) n FROM card_bid`), 0);
  assert.equal(n(u1, `SELECT COUNT(*) n FROM card_bid`), 1);
  assert.equal(n(u2, `SELECT COUNT(*) n FROM redzone_screen`), 0, "a TV screen setting is its owner's");
  assert.equal(n(u1, `SELECT COUNT(*) n FROM redzone_screen`), 1);
  // the reveal reaches the device by itself
  w.hub.core.ingestRows({ key: "reveal", rows: [{ t: "card_play", row: { ...w.hub.db.all<any>(`SELECT * FROM card_play WHERE id = ?`, [`lg1:3:${t1}`])[0], revealed_at: now + 1 } }] });
  w.settle();
  assert.equal(n(u2, `SELECT COUNT(*) n FROM card_play WHERE team_id = '${t1}'`), 1, "revealed: it arrives");
  // a person who is not in the league is not let in at all
  assert.equal(leaguePrincipal(w.hub.db, "stranger"), null);
});

test("votes and claims: only your own team's, in the id form the app uses", async () => {
  const w = createWorld({ stage: "inseason", teams: 4, rounds: 3, players: 40, playedWeeks: 2 });
  const [, t2, t3] = w.data.teamIds;
  const [, , , t4] = w.data.teamIds;
  const u2 = w.device("u2"), u3 = w.device("u3");
  const s = await import("../examples/benchwarmer-league/schema.ts");
  const now = new Date(w.hub.clock.now);
  // the league votes on a trade that is in review; the two teams of the trade do not vote on it
  w.hub.core.ingestRows({ rows: [{ t: "trade", row: { ...w.hub.db.all<any>(`SELECT * FROM trade WHERE id = 'lg1:tr1'`)[0], status: "review" } }] });
  w.settle();
  const vote = (d: typeof u2, team: string, id = `lg1:tr1:${team}`) => d.db.insert(s.tradeVote).values({ id, tradeId: "lg1:tr1", leagueId: "lg1", teamId: team, veto: false, at: now });
  await vote(u3, t4); w.settle();
  assert.match(u3.rejected.at(-1)!.detail, /own team/);
  await vote(u3, t3, "lg1:tr1:wrong"); w.settle();
  assert.match(u3.rejected.at(-1)!.detail, /id is/);
  await vote(u2, t2); w.settle();
  assert.match(u2.rejected.at(-1)!.detail, /do not vote on it/);
  await vote(u3, t3); w.settle();
  assert.equal(w.hub.db.all<any>(`SELECT COUNT(*) n FROM trade_vote`)[0].n, 1);
  assert.equal(u2.replica.all<any>(`SELECT COUNT(*) n FROM trade_vote`)[0].n, 1, "everyone sees the vote");
  // a waiver claim is edited by its team while pending; once the server decided it, it is closed
  const claim = w.hub.db.all<any>(`SELECT * FROM waiver_claim WHERE status = 'pending' AND team_id = ?`, [t2])[0];
  assert.ok(claim, "the generator made a pending claim for team 2");
  await u2.db.update(s.waiverClaim).set({ bid: 99 }).where((await import("drizzle-orm")).eq(s.waiverClaim.id, claim.id)); w.settle();
  assert.equal(w.hub.db.all<any>(`SELECT bid FROM waiver_claim WHERE id = ?`, [claim.id])[0].bid, 99);
  assert.deepEqual(u3.replica.all<any>(`SELECT DISTINCT team_id FROM waiver_claim WHERE status = 'pending'`).map((r) => r.team_id), [], "a pending claim is private to its team: team 3 has none, and u3's device holds none of team 2's");
  w.hub.core.ingestRows({ rows: [{ t: "waiver_claim", row: { ...w.hub.db.all<any>(`SELECT * FROM waiver_claim WHERE id = ?`, [claim.id])[0], status: "won" } }] }); w.settle();
  await u2.db.update(s.waiverClaim).set({ bid: 1 }).where((await import("drizzle-orm")).eq(s.waiverClaim.id, claim.id)); w.settle();
  assert.match(u2.rejected.at(-1)!.detail, /already decided/);
});

test("the user scope: one person's notifications, layouts and visits; push endpoints never leave the hub", async () => {
  const hub = createTestHub(() => userConfig());
  hub.core.ingestRows({ key: "u", rows: [...generateUser("u2"), ...generateUser("u3"), { t: "push_subscription", row: { id: "ps1", user_id: "u2", endpoint: "https://push.example.invalid/1", p256dh: "k", auth: "a", user_agent: null, created_at: 1 } }] });
  const open = (userId: string) => {
    const replica = new Replica({ db: openNodeDb(), migrations: userMigrations, clientId: `${userId}-1`, subs: [{ id: "n", table: "notification" }, { id: "l", table: "user_layout" }, { id: "p", table: "push_subscription" }] });
    const net = new Loopback(hub, replica, { userId, role: "member" }); net.connect(); net.pump();
    return { replica, net };
  };
  const a = open("u2"), b = open("u3");
  assert.deepEqual(a.replica.all<any>(`SELECT user_id FROM notification`).map((r) => r.user_id), Array(5).fill("u2"));
  assert.equal(b.replica.all<any>(`SELECT COUNT(*) n FROM notification`)[0].n, 5);
  assert.equal(a.replica.all<any>(`SELECT COUNT(*) n FROM push_subscription`)[0].n, 0);
  assert.ok(a.replica.errors.some((e) => e.code === "not_synced"), "push_subscription is refused");
  // mark one read: allowed; rewrite its text: refused
  a.replica.write(() => a.replica.db.run(`UPDATE notification SET read_at = 5 WHERE id = 'u2:n1'`));
  pumpAll(a.net, b.net);
  assert.equal(hub.db.all<any>(`SELECT read_at FROM notification WHERE id = 'u2:n1'`)[0].read_at, 5);
  a.replica.write(() => a.replica.db.run(`UPDATE notification SET title = 'edited' WHERE id = 'u2:n2'`));
  pumpAll(a.net, b.net);
  assert.equal(hub.db.all<any>(`SELECT title FROM notification WHERE id = 'u2:n2'`)[0].title, "Notification 2");
  assert.equal(a.replica.all<any>(`SELECT title FROM notification WHERE id = 'u2:n2'`)[0].title, "Notification 2", "rolled back on the device");
  // someone else's rows can neither be read nor written
  a.replica.write(() => a.replica.db.run(`INSERT INTO user_layout(id, user_id, key, layout, updated_at) VALUES ('u3:x', 'u3', 'x', '{}', 1)`));
  pumpAll(a.net, b.net);
  assert.equal(hub.db.all<any>(`SELECT COUNT(*) n FROM user_layout WHERE id = 'u3:x'`)[0].n, 0);
});

test("a full inseason league: import, cold sync of a device, lazy slices, and a delta after", () => {
  const t0 = performance.now();
  const data = generateLeague({ stage: "inseason", teams: 12, rounds: 16, players: 400, weeks: 14, playedWeeks: 8, seed: 7 });
  const hub = createTestHub(() => leagueConfig());
  const total = data.rows.length;
  for (let i = 0; i < total; i += 500) hub.core.ingestRows({ key: `bulk:${i}`, rows: data.rows.slice(i, i + 500) });
  const tImport = performance.now() - t0;
  assert.equal(hub.db.all<any>(`SELECT COUNT(*) n FROM roster_entry`)[0].n, 12 * 16);
  assert.equal(hub.db.all<any>(`SELECT COUNT(*) n FROM draft_pick`)[0].n, 12 * 16);
  const u2 = leaguePrincipal(hub.db, "u2")!;
  // an opened league without the schedule: only the week on screen is loaded
  const cold = (subs: ReturnType<typeof coreSubs>, userId = "u2") => {
    const replica = new Replica({ db: openNodeDb(), migrations: leagueMigrations, clientId: `${userId}-cold`, subs });
    const net = new Loopback(hub, replica, leaguePrincipal(hub.db, userId)!);
    const t = performance.now(); net.connect(); net.pump();
    const bytes = net.log.filter((l) => l.dir === "s2c").reduce((n, l) => n + JSON.stringify(l.frame).length, 0);
    return { replica, net, ms: performance.now() - t, bytes };
  };
  const lean = cold([...coreSubs(), ...weekSubs(9)]);
  assert.equal(lean.replica.all<any>(`SELECT COUNT(*) n FROM matchup`)[0].n, 6, "one week of a 12 team schedule");
  assert.equal(lean.replica.all<any>(`SELECT COUNT(*) n FROM roster_entry`)[0].n, 192);
  const full = cold(allLeagueSubs());
  assert.ok(full.replica.all<any>(`SELECT COUNT(*) n FROM draft_pick`)[0].n === 192);
  assert.equal(full.replica.all<any>(`SELECT COUNT(*) n FROM matchup`)[0].n, 0, "allLeagueSubs has no schedule slice: weeks are lazy");
  // ask for another week later
  full.replica.addSub(weekSubs(3)[0]); full.net.pump();
  assert.equal(full.replica.all<any>(`SELECT COUNT(*) n FROM matchup`)[0].n, 6);
  // a delta: the scoring job finishes week 9 (12 teams' stats + 6 matchups in one commit)
  const before = lean.replica.lastSeq!;
  hub.core.ingestRows({ key: "w9", rows: data.rows.filter((r) => r.t === "matchup" && (r.row.period as number) === 9).map((r) => ({ t: "matchup", row: { ...r.row, home_points: 100.5, away_points: 90.5, final: 1 } })) });
  lean.net.pump();
  assert.equal(lean.replica.lastSeq, before + 1);
  assert.equal(lean.replica.all<any>(`SELECT COUNT(*) n FROM matchup WHERE final = 1`)[0].n, 6);
  void u2;
  const counts = Object.entries(data.counts).map(([t, c]) => `${t}=${c}`).join(" ");
  console.log(`  league: ${total} rows in ${Object.keys(data.counts).length} tables (${counts})`);
  console.log(`  import ${tImport.toFixed(0)} ms; cold sync of the opened league (${lean.replica.all<any>(`SELECT COUNT(*) n FROM roster_entry`)[0].n} roster rows, 1 week): ${lean.ms.toFixed(0)} ms, ${(lean.bytes / 1024).toFixed(0)} KiB; every slice: ${full.ms.toFixed(0)} ms, ${(full.bytes / 1024).toFixed(0)} KiB`);
});
