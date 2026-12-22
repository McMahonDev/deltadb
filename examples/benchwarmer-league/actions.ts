/**
 * The league client's WRITES: Benchwarmer's Zero mutators, as plain Drizzle calls on the local database. Each function is what a
 * mutator body did on the CLIENT (optimistic) side, and nothing else: the checks that need the whole truth (turn order, locks, roster
 * arithmetic, who may do what) are the hub's `policy` / `onWrite` rules (rules.ts), which run again on the server's copy. A function
 * here may refuse early (`ActionError`) only with what the device can already see; a write the hub refuses comes back through
 * `onRejected` and the device rolls it back.
 *
 * Names mirror the Zero mutator names (`draft.pick`, `trades.accept`...): mapping.ts lists all 74 and what each became.
 */
import { and, eq } from "drizzle-orm";
import type { SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import { autoLineup, BENCH, lineupMove, normalizeSettings, placeFor, rosterLimit, type Settings } from "./logic.ts";
import * as s from "./schema.ts";
import type { SettingChange, WidgetLayout } from "./types.ts";
import * as u from "./user-schema.ts";

export type LeagueDb = SqliteRemoteDatabase<typeof s>;
export type UserDb = SqliteRemoteDatabase<typeof u>;

export class ActionError extends Error {}
const fail = (m: string): never => { throw new ActionError(m); };

export interface ActionEnv<D> {
  db: D;
  userId: string;
  /** the team this user manages (null for a commissioner without one) */
  teamId: string | null;
  leagueId: string;
  now(): number;
  uuid(): string;
}

export function leagueActions(env: ActionEnv<LeagueDb>) {
  const { db, leagueId } = env;
  const at = () => new Date(env.now());
  const team = (id?: string) => id ?? env.teamId ?? fail("You do not manage a team in this league.");
  const settings = async (): Promise<Settings> => normalizeSettings((await db.select().from(s.league).where(eq(s.league.id, leagueId)).get())?.settings);
  const rosterRows = async (teamId: string) => (await db.select({ id: s.rosterEntry.id, playerId: s.rosterEntry.playerId, slot: s.rosterEntry.slot, position: s.player.position, adp: s.player.adp }).from(s.rosterEntry).innerJoin(s.player, eq(s.player.id, s.rosterEntry.playerId)).where(eq(s.rosterEntry.teamId, teamId)).all());
  const pickId = (overall: number) => `${leagueId}:${overall}`;

  return {
    league: {
      /** commissioner */
      rename: (name: string) => db.update(s.league).set({ name: name.trim() || fail("Give the league a name."), updatedAt: at() }).where(eq(s.league.id, leagueId)),
      setDuesPaid: (memberId: string, paid: boolean) => db.update(s.leagueMember).set({ duesPaid: paid }).where(eq(s.leagueMember.id, memberId)),
      /** commissioner, before the draft; the hub appends each team to the draft order and the waiver priority */
      addPlaceholderTeams: (names: string[]) => db.batch(names.map((name) => { const id = env.uuid(); return db.insert(s.fantasyTeam).values({ id, leagueId, name, abbr: name.split(/\s+/).map((w) => w[0] ?? "").join("").toUpperCase().slice(0, 4) || "TM", waiverPriority: 0, franchiseId: id, createdAt: at() }); }) as [any, ...any[]]),
    },
    team: {
      rename: (name: string, teamId?: string) => db.update(s.fantasyTeam).set({ name: name.trim() || fail("Give the team a name.") }).where(eq(s.fantasyTeam.id, team(teamId))),
      setAutodraft: (on: boolean, teamId?: string) => db.update(s.fantasyTeam).set({ autodraft: on }).where(eq(s.fantasyTeam.id, team(teamId))),
      setAutoLineup: (on: boolean, teamId?: string) => db.update(s.fantasyTeam).set({ autoLineup: on }).where(eq(s.fantasyTeam.id, team(teamId))),
    },
    draft: {
      /** commissioner, before the draft starts: rounds, seconds per pick, the order */
      setup: (c: { rounds?: number; pickSeconds?: number; order?: string[] }) => db.update(s.draft).set(c).where(eq(s.draft.id, leagueId)),
      /** commissioner: the hub stamps the clock */
      start: () => db.update(s.draft).set({ status: "live" }).where(eq(s.draft.id, leagueId)),
      pause: () => db.update(s.draft).set({ status: "paused" }).where(eq(s.draft.id, leagueId)),
      resume: () => db.update(s.draft).set({ status: "live" }).where(eq(s.draft.id, leagueId)),
      /** a plain INSERT: the hub checks the turn and does the rest (roster, clock) */
      async pick(playerId: string, teamId?: string) {
        const d = await db.select().from(s.draft).where(eq(s.draft.id, leagueId)).get() ?? fail("There is no draft yet.");
        const overall = d.currentPick;
        return db.insert(s.draftPick).values({ id: pickId(overall), draftId: leagueId, leagueId, overall, round: Math.ceil(overall / d.order.length), teamId: team(teamId), playerId, cardKind: null, pickedBy: env.userId, auto: false, pickedAt: at() });
      },
      /** commissioner: take back the last pick */
      async undo() {
        const d = await db.select().from(s.draft).where(eq(s.draft.id, leagueId)).get() ?? fail("There is no draft yet.");
        if (d.currentPick <= 1) fail("There is no pick to undo.");
        return db.delete(s.draftPick).where(eq(s.draftPick.id, pickId(d.currentPick - 1)));
      },
      async queueAdd(playerId: string, teamId?: string) {
        const t = team(teamId), q = await db.select().from(s.draftQueue).where(eq(s.draftQueue.teamId, t)).all();
        if (q.some((x) => x.playerId === playerId)) return;
        return db.insert(s.draftQueue).values({ id: `${t}:${playerId}`, leagueId, teamId: t, playerId, rank: Math.max(0, ...q.map((x) => x.rank)) + 1 });
      },
      queueRemove: (playerId: string, teamId?: string) => db.delete(s.draftQueue).where(and(eq(s.draftQueue.teamId, team(teamId)), eq(s.draftQueue.playerId, playerId))),
      /** the queue in a new order: ONE batch */
      async queueReorder(playerIds: string[], teamId?: string) {
        const t = team(teamId);
        return db.batch(playerIds.map((p, i) => db.update(s.draftQueue).set({ rank: i + 1 }).where(and(eq(s.draftQueue.teamId, t), eq(s.draftQueue.playerId, p)))) as [any, ...any[]]);
      },
      /** commissioner, before the draft */
      setOrderMethod: (method: "manual" | "random" | "reverse_standings" | "playoff_finish", order?: string[]) => db.update(s.draft).set({ orderMethod: method, ...(order ? { order } : {}) }).where(eq(s.draft.id, leagueId)),
      scheduleDraft: (atMs: number | null) => db.update(s.draft).set({ scheduledAt: atMs === null ? null : new Date(atMs) }).where(eq(s.draft.id, leagueId)),
      /** commissioner: the SERVER shuffles (any order written here is replaced) */
      runLottery: () => db.update(s.draft).set({ lotteryAt: at() }).where(eq(s.draft.id, leagueId)),
    },
    lineup: {
      /** Move a player to a slot; whoever holds it swaps into the mover's slot (or the bench). The writes are ordered so every state is legal. */
      async move(playerId: string, slot: string, teamId?: string) {
        const rows = await rosterRows(team(teamId));
        const plan = lineupMove(rows, playerId, slot);
        if (typeof plan === "string") return fail(plan);
        if (!plan.length) return;
        const byPlayer = new Map(rows.map((r) => [r.playerId, r.id]));
        return db.batch(plan.map((m) => db.update(s.rosterEntry).set({ slot: m.slot }).where(eq(s.rosterEntry.id, byPlayer.get(m.playerId)!))) as [any, ...any[]]);
      },
      /** The best lineup by `score` (a projection from the sport scope, or ADP): bench everyone who moves, then place them: ONE batch */
      async auto(score: (playerId: string) => number, teamId?: string) {
        const t = team(teamId), rows = await rosterRows(t), want = autoLineup(await settings(), rows.map((r) => ({ playerId: r.playerId, position: r.position, score: score(r.playerId) })));
        const moves = rows.filter((r) => want.get(r.playerId) !== r.slot);
        if (!moves.length) return;
        // legal at every step: everyone who changes goes to the bench first (a starter that stays is never touched), then to the new slot
        const bench = moves.filter((r) => r.slot !== BENCH && r.slot !== "IR").map((r) => db.update(s.rosterEntry).set({ slot: BENCH }).where(eq(s.rosterEntry.id, r.id)));
        const place = moves.filter((r) => want.get(r.playerId) !== BENCH).map((r) => db.update(s.rosterEntry).set({ slot: want.get(r.playerId)! }).where(eq(s.rosterEntry.id, r.id)));
        return db.batch([...bench, ...place] as [any, ...any[]]);
      },
      /** a whole lineup at once, {playerId: slot} */
      async set(lineup: Record<string, string>, teamId?: string) {
        const rows = await rosterRows(team(teamId)), moves = rows.filter((r) => lineup[r.playerId] && lineup[r.playerId] !== r.slot);
        return db.batch([...moves.map((r) => db.update(s.rosterEntry).set({ slot: BENCH }).where(eq(s.rosterEntry.id, r.id))), ...moves.filter((r) => lineup[r.playerId] !== BENCH).map((r) => db.update(s.rosterEntry).set({ slot: lineup[r.playerId] }).where(eq(s.rosterEntry.id, r.id)))] as [any, ...any[]]);
      },
    },
    lineupDay: {
      /** daily lineups: the plan for one day (an upsert of one row) */
      async set(day: string, slots: Record<string, string>, teamId?: string) {
        const t = team(teamId), id = `${t}:${day}`;
        return db.insert(s.lineupPlan).values({ id, leagueId, teamId: t, day, slots, updatedAt: at() }).onConflictDoUpdate({ target: s.lineupPlan.id, set: { slots, updatedAt: at() } });
      },
    },
    roster: {
      /** a free agent joins (optionally dropping someone first: the drop is ordered before the add so the roster never overflows) */
      async add(playerId: string, dropPlayerId?: string, teamId?: string) {
        const t = team(teamId), rows = await rosterRows(t), st = await settings();
        const p = await db.select().from(s.player).where(eq(s.player.id, playerId)).get() ?? fail("Unknown player.");
        const kept = rows.filter((r) => r.playerId !== dropPlayerId);
        if (dropPlayerId && kept.length === rows.length) fail("That player is not on your team.");
        const slot = placeFor(st, kept, p.position) ?? fail(`Your roster is full (${rosterLimit(st)}). Choose someone to drop.`);
        const ops = [
          ...(dropPlayerId ? [db.delete(s.rosterEntry).where(eq(s.rosterEntry.id, rows.find((r) => r.playerId === dropPlayerId)!.id))] : []),
          db.insert(s.rosterEntry).values({ id: `${leagueId}:${playerId}`, leagueId, teamId: t, playerId, slot, acquiredVia: "free_agent", acquiredAt: at() }),
        ];
        return db.batch(ops as [any, ...any[]]);
      },
      async drop(playerId: string, teamId?: string) {
        const e = (await rosterRows(team(teamId))).find((r) => r.playerId === playerId) ?? fail("That player is not on your team.");
        return db.delete(s.rosterEntry).where(eq(s.rosterEntry.id, e.id));
      },
    },
    waivers: {
      async claim(addPlayerId: string, dropPlayerId: string | null, bid: number, teamId?: string) {
        const t = team(teamId), mine = await db.select().from(s.waiverClaim).where(and(eq(s.waiverClaim.teamId, t), eq(s.waiverClaim.status, "pending"))).all();
        if (mine.some((c) => c.addPlayerId === addPlayerId)) fail("You already have a claim on that player.");
        return db.insert(s.waiverClaim).values({ id: env.uuid(), leagueId, teamId: t, addPlayerId, dropPlayerId, bid, rank: Math.max(0, ...mine.map((c) => c.rank)) + 1, status: "pending", createdAt: at() });
      },
      update: (claimId: string, patch: { bid?: number; dropPlayerId?: string | null }) => db.update(s.waiverClaim).set(patch).where(eq(s.waiverClaim.id, claimId)),
      cancel: (claimId: string) => db.update(s.waiverClaim).set({ status: "canceled" }).where(eq(s.waiverClaim.id, claimId)),
      /** claims in a new order: ONE batch */
      reorder: (claimIds: string[]) => db.batch(claimIds.map((id, i) => db.update(s.waiverClaim).set({ rank: i + 1 }).where(eq(s.waiverClaim.id, id))) as [any, ...any[]]),
      /** commissioner: waiver priority, first to last */
      setOrder: (teamIds: string[]) => db.batch(teamIds.map((id, i) => db.update(s.fantasyTeam).set({ waiverPriority: i + 1 }).where(eq(s.fantasyTeam.id, id))) as [any, ...any[]]),
    },
    trades: {
      /** a trade and its items are ONE batch (all or nothing); the hub stamps the expiry */
      propose(toTeamId: string, give: { players?: string[] }, get: { players?: string[] }, note: string | null = null, drops: { mine?: string[]; theirs?: string[] } = {}) {
        const from = team(), id = env.uuid(), now = at();
        const item = (fromTeam: string, toTeam: string, playerId: string, n: number) => db.insert(s.tradeItem).values({ id: `${id}:${n}`, tradeId: id, leagueId, fromTeamId: fromTeam, toTeamId: toTeam, playerId });
        const items = [...(give.players ?? []).map((p, i) => item(from, toTeamId, p, i)), ...(get.players ?? []).map((p, i) => item(toTeamId, from, p, 100 + i))];
        if (!items.length) fail("A trade needs a player in it.");
        return Object.assign(db.batch([db.insert(s.trade).values({ id, leagueId, proposerTeamId: from, receiverTeamId: toTeamId, status: "proposed", note, proposerDrops: drops.mine ?? [], receiverDrops: drops.theirs ?? [], proposedBy: env.userId, createdAt: now, expiresAt: now }), ...items] as [any, ...any[]]), { tradeId: id });
      },
      /** the receiver says yes: `review` is the REQUEST, the hub decides what the trade becomes (in review, or completed at once) */
      accept: (tradeId: string) => db.update(s.trade).set({ status: "review" }).where(eq(s.trade.id, tradeId)),
      reject: (tradeId: string) => db.update(s.trade).set({ status: "rejected" }).where(eq(s.trade.id, tradeId)),
      cancel: (tradeId: string) => db.update(s.trade).set({ status: "canceled" }).where(eq(s.trade.id, tradeId)),
      /** another team votes to veto a trade in review (or takes the veto back: `veto: false`) */
      vote: (tradeId: string, veto: boolean) => { const t = team(); return db.insert(s.tradeVote).values({ id: `${tradeId}:${t}`, tradeId, leagueId, teamId: t, veto, at: at() }).onConflictDoUpdate({ target: s.tradeVote.id, set: { veto, at: at() } }); },
      approve: (tradeId: string) => db.update(s.trade).set({ status: "completed" }).where(eq(s.trade.id, tradeId)),
      veto: (tradeId: string) => db.update(s.trade).set({ status: "vetoed" }).where(eq(s.trade.id, tradeId)),
      reverse: (tradeId: string) => db.update(s.trade).set({ status: "reversed" }).where(eq(s.trade.id, tradeId)),
    },
    offseason: {
      setNextDues: (memberId: string, paid: boolean) => db.update(s.leagueMember).set({ nextDuesPaid: paid }).where(eq(s.leagueMember.id, memberId)),
      /** a rule change or a poll on the ballot; proposing a rule is a yes from your team: ONE batch */
      propose(p: { kind: "rule" | "poll"; title: string; note?: string | null; changes?: SettingChange[] | null; options?: string[] | null }) {
        const t = team(), id = env.uuid(), now = at();
        if (p.kind === "poll" && (p.options?.length ?? 0) < 2) fail("A poll needs at least two choices.");
        return db.batch([
          db.insert(s.proposal).values({ id, leagueId, teamId: t, byUserId: env.userId, kind: p.kind, title: p.title, note: p.note ?? null, changes: p.kind === "rule" ? p.changes ?? [] : null, options: p.kind === "poll" ? p.options : null, status: "open", winner: null, createdAt: now, resolvedAt: null }),
          ...(p.kind === "rule" ? [db.insert(s.proposalVote).values({ id: `${id}:${t}`, proposalId: id, leagueId, teamId: t, choice: 1, at: now })] : []),
        ] as [any, ...any[]]);
      },
      vote: (proposalId: string, choice: number) => { const t = team(); return db.insert(s.proposalVote).values({ id: `${proposalId}:${t}`, proposalId, leagueId, teamId: t, choice, at: at() }).onConflictDoUpdate({ target: s.proposalVote.id, set: { choice, at: at() } }); },
      withdraw: (proposalId: string) => db.update(s.proposal).set({ status: "withdrawn", resolvedAt: at() }).where(eq(s.proposal.id, proposalId)),
      /** commissioner: break a tie */
      decide: (proposalId: string, pass: boolean, winner: number | null = null) => db.update(s.proposal).set({ status: pass ? "passed" : "failed", winner, resolvedAt: at() }).where(eq(s.proposal.id, proposalId)),
    },
    changeRequest: {
      create: (note: string, closesAtMs: number) => { const id = env.uuid(); return db.insert(s.changeRequest).values({ id, leagueId, teamId: env.teamId, byUserId: env.userId, note, status: "open", createdAt: at(), closesAt: new Date(closesAtMs), resolvedAt: null, resolution: null }); },
      vote: (requestId: string, yes: boolean, note: string | null = null) => { const t = team(); return db.insert(s.changeRequestVote).values({ id: `${requestId}:${t}`, requestId, leagueId, teamId: t, yes, note, at: at() }).onConflictDoUpdate({ target: s.changeRequestVote.id, set: { yes, note, at: at() } }); },
      withdraw: (requestId: string) => db.update(s.changeRequest).set({ status: "withdrawn", resolvedAt: at() }).where(eq(s.changeRequest.id, requestId)),
      decide: (requestId: string, pass: boolean) => db.update(s.changeRequest).set({ status: pass ? "passed" : "failed", resolvedAt: at() }).where(eq(s.changeRequest.id, requestId)),
    },
    cards: {
      discard: (cardId: string) => db.update(s.card).set({ status: "discarded" }).where(eq(s.card.id, cardId)),
      bid: (cardId: string, bid: number) => { const t = team(); return db.insert(s.cardBid).values({ id: `${cardId}:${t}`, leagueId, cardId, teamId: t, bid, status: "pending", createdAt: at(), processedAt: null }).onConflictDoUpdate({ target: s.cardBid.id, set: { bid, status: "pending", createdAt: at(), processedAt: null } }); },
      cancelBid: (cardId: string) => db.delete(s.cardBid).where(eq(s.cardBid.id, `${cardId}:${team()}`)),
    },
    redzone: {
      set: (screen: { featuredMatchupId?: string | null; auto?: boolean; takeovers?: { td: boolean; lead: boolean; big: boolean; turnover: boolean }; sound?: boolean }) => {
        const id = `${leagueId}:${env.userId}`;
        return db.insert(s.redzoneScreen).values({ id, leagueId, userId: env.userId, featuredMatchupId: screen.featuredMatchupId ?? null, auto: screen.auto ?? true, takeovers: screen.takeovers ?? { td: true, lead: true, big: true, turnover: true }, sound: screen.sound ?? false, updatedAt: at() }).onConflictDoUpdate({ target: s.redzoneScreen.id, set: { ...screen, updatedAt: at() } });
      },
    },
    notification: {
      gameAlerts: (memberId: string, on: boolean) => db.update(s.leagueMember).set({ gameAlerts: on }).where(eq(s.leagueMember.id, memberId)),
    },
  };
}
export type LeagueActions = ReturnType<typeof leagueActions>;

/** The person's own scope: layouts, what's-new, notifications. Plain writes, no server rule beyond "your own rows". */
export function userActions(env: ActionEnv<UserDb>) {
  const { db, userId } = env;
  const at = () => new Date(env.now());
  return {
    layout: {
      save: (key: string, layout: WidgetLayout) => db.insert(u.userLayout).values({ id: `${userId}:${key}`, userId, key, layout, updatedAt: at() }).onConflictDoUpdate({ target: u.userLayout.id, set: { layout, updatedAt: at() } }),
    },
    visit: {
      save: (snap: { at: number; matchups: Array<{ id: string; mine: number; theirs: number }> }) => db.insert(u.userVisit).values({ id: userId, userId, last: snap, history: [snap], visitAt: at(), viewedAt: null, cleared: {}, updatedAt: at() }).onConflictDoUpdate({ target: u.userVisit.id, set: { last: snap, visitAt: at(), updatedAt: at() } }),
      viewed: () => db.update(u.userVisit).set({ viewedAt: at() }).where(eq(u.userVisit.id, userId)),
      async clear(key: string) { const v = await db.select().from(u.userVisit).where(eq(u.userVisit.id, userId)).get(); return db.update(u.userVisit).set({ cleared: { ...(v?.cleared ?? {}), [key]: env.now() } }).where(eq(u.userVisit.id, userId)); },
      async unclear(key: string) { const v = await db.select().from(u.userVisit).where(eq(u.userVisit.id, userId)).get(); const { [key]: _, ...rest } = v?.cleared ?? {}; return db.update(u.userVisit).set({ cleared: rest }).where(eq(u.userVisit.id, userId)); },
    },
    notification: {
      read: (id: string) => db.update(u.notification).set({ readAt: at() }).where(eq(u.notification.id, id)),
      readSome: (ids: string[]) => db.batch(ids.map((id) => db.update(u.notification).set({ readAt: at() }).where(eq(u.notification.id, id))) as [any, ...any[]]),
      async readAll() { const unread = await db.select({ id: u.notification.id }).from(u.notification).where(eq(u.notification.userId, userId)).all(); return unread.length ? db.batch(unread.map((n) => db.update(u.notification).set({ readAt: at() }).where(eq(u.notification.id, n.id))) as [any, ...any[]]) : undefined; },
    },
  };
}
export type UserActions = ReturnType<typeof userActions>;
