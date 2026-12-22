/** Hub configuration for the three scopes (league, user, sport), runtime-neutral (the Durable Object classes in hub.ts only wrap these). */
import type { Db } from "../../src/core/db.ts";
import type { HubConfig } from "../../src/server/core.ts";
import { migrations as leagueMigrations } from "./generated/league.ts";
import { migrations as sportMigrations } from "./generated/sport.ts";
import { migrations as userMigrations } from "./generated/user.ts";
import { leagueAlarm } from "./jobs.ts";
import { leagueRules, type LeaguePrincipal } from "./rules.ts";
import { sportRules } from "./sport-rules.ts";
import { userRules } from "./user-rules.ts";

/** `onAlarm` runs the league's timers (draft clock, trade review, waiver run) and delivers the outbox; pass your own with `leagueAlarm(deliver)` */
export const leagueConfig = (extra: Partial<HubConfig> = {}): HubConfig => ({ migrations: leagueMigrations, rules: leagueRules, onAlarm: leagueAlarm(), ...extra });
export const sportConfig = (extra: Partial<HubConfig> = {}): HubConfig => ({ migrations: sportMigrations, rules: sportRules, ...extra });
export const userConfig = (extra: Partial<HubConfig> = {}): HubConfig => ({ migrations: userMigrations, rules: userRules, ...extra });

/** What a league hub does when a socket connects: the verified user id (from the Worker in front) becomes a principal through league_member. */
export function leaguePrincipal(db: Db, userId: string): LeaguePrincipal | null {
  const m = db.all<{ role: LeaguePrincipal["role"]; team_id: string | null }>(`SELECT role, team_id FROM league_member WHERE user_id = ?`, [userId])[0];
  return m ? { userId, role: m.role, teamId: m.team_id } : null;
}
