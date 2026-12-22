/**
 * Hub-side building blocks for server logic: a write is a LIST OF STATEMENTS computed from a read of the current state.
 *
 * The same list is run by both kinds of server code the library has today:
 *   - an `onWrite` hook, inside the commit of the client write that triggered it:     `apply(c.db, stmts)`
 *   - the alarm (`HubConfig.onAlarm`), as a trusted write of its own:                 `core.ingest({ key, statements: stmts })`
 * so a rule (a draft pick, a trade, a waiver run) is written once. The functions that build statements only READ; they never see their
 * own writes, so each one computes everything from the state before it.
 */
import type { Db, Param, Row } from "../../src/core/db.ts";
import type { HubCore } from "../../src/server/core.ts";
import { normalizeSettings, type Settings } from "./logic.ts";

export interface Stmt { sql: string; params: Param[] }
export type Reader = Pick<Db, "all">;
export const stmt = (sql: string, ...params: Param[]): Stmt => ({ sql, params });
export const apply = (db: Db, stmts: Stmt[]) => { for (const s of stmts) db.run(s.sql, s.params); };
/** run statements as one trusted commit (alarm code): fanned out to sockets like any write. `key` makes a retried alarm a no-op. */
export const commit = (core: HubCore, key: string, stmts: Stmt[]) => stmts.length ? core.ingest({ key, statements: stmts }) : null;

export const one = <T = Row>(db: Reader, sql: string, ...params: Param[]): T | undefined => db.all<T>(sql, params)[0];
export const settingsOf = (db: Reader, leagueId: string): Settings => normalizeSettings(one<{ settings: string }>(db, `SELECT settings FROM league WHERE id = ?`, leagueId)?.settings);

// ---- timers: "the server does this at a time" is a row, and the hub's alarm is armed for the earliest ----------------------------------
export const setTimer = (id: string, kind: string, dueAt: number): Stmt => stmt(`INSERT INTO timer(id, kind, due_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET due_at = excluded.due_at`, id, kind, dueAt);
export const clearTimer = (id: string): Stmt => stmt(`DELETE FROM timer WHERE id = ?`, id);
export const nextDue = (db: Reader): number | null => one<{ d: number | null }>(db, `SELECT min(due_at) d FROM timer`)?.d ?? null;
export const outboxPending = (db: Reader): number => one<{ n: number }>(db, `SELECT count(*) n FROM outbox WHERE delivered_at IS NULL`)?.n ?? 0;

// ---- the activity feed and notifications ---------------------------------------------------------------------------------------------------
export const logTx = (leagueId: string, id: string, kind: string, teamId: string | null, add: string | null, drop: string | null, by: string | null, now: number): Stmt =>
  stmt(`INSERT OR IGNORE INTO "transaction"(id, league_id, team_id, kind, add_player_id, drop_player_id, by_user_id, at) VALUES (?,?,?,?,?,?,?,?)`, id, leagueId, teamId, kind, add, drop, by, now);

export const managersOf = (db: Reader, leagueId: string, teamIds: string[]): string[] =>
  db.all<{ user_id: string; team_id: string | null }>(`SELECT user_id, team_id FROM league_member WHERE league_id = ?`, [leagueId]).filter((m) => m.team_id && teamIds.includes(m.team_id)).map((m) => m.user_id);
export const allMembers = (db: Reader, leagueId: string): string[] => db.all<{ user_id: string }>(`SELECT user_id FROM league_member WHERE league_id = ?`, [leagueId]).map((m) => m.user_id);

/** A notification for people in OTHER scopes (their user scope): written with its cause, delivered by the alarm. `key` makes it once-only. */
export const notify = (leagueId: string, userIds: string[], key: string, kind: string, title: string, body: string, url: string | null, now: number): Stmt[] =>
  userIds.length ? [stmt(`INSERT OR IGNORE INTO outbox(id, league_id, kind, user_ids, title, body, url, created_at) VALUES (?,?,?,?,?,?,?,?)`, key, leagueId, kind, JSON.stringify([...new Set(userIds)]), title, body, url, now)] : [];

// ---- roster reads ----------------------------------------------------------------------------------------------------------------------------
export interface RosterRow { id: string; player_id: string; slot: string; position: string }
export const rosterOf = (db: Reader, leagueId: string, teamId: string): RosterRow[] =>
  db.all<RosterRow>(`SELECT r.id, r.player_id, r.slot, p.position FROM roster_entry r JOIN player p ON p.id = r.player_id WHERE r.league_id = ? AND r.team_id = ?`, [leagueId, teamId]);
/** statements that put a dropped player on waivers (none when the league has no waiting period) */
export const putOnWaivers = (s: Settings, leagueId: string, playerId: string, until: number | null): Stmt[] =>
  until === null ? [] : [stmt(`INSERT INTO player_waiver(id, league_id, player_id, until) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET until = excluded.until`, `${leagueId}:${playerId}`, leagueId, playerId, until)];
