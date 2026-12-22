/** The four Benchwarmer tables that belong to a USER, not to a league: they live in the user's own scope (one Durable Object per user). */
import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { VisitCleared, VisitSnap, WidgetLayout } from "./types.ts";

const ts = (name: string) => integer(name, { mode: "timestamp_ms" });
const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>();
const now = sql`(unixepoch() * 1000)`;

export const notification = sqliteTable("notification", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  leagueId: text("league_id"), // another scope's id: a plain reference, not a foreign key
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  url: text("url"),
  createdAt: ts("created_at").notNull(),
  readAt: ts("read_at"),
  pushedAt: ts("pushed_at"),
}, (t) => [index("notification_user_created_idx").on(t.userId, t.createdAt), index("notification_pushed_idx").on(t.pushedAt)]);

/** A browser's push endpoint (never synced). */
export const pushSubscription = sqliteTable("push_subscription", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  createdAt: ts("created_at").notNull().default(now),
}, (t) => [index("push_subscription_user_idx").on(t.userId)]);

export const userLayout = sqliteTable("user_layout", {
  id: text("id").primaryKey(), // `${userId}:${key}`
  userId: text("user_id").notNull(),
  key: text("key").notNull(),
  layout: json<WidgetLayout>("layout").notNull(),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [index("user_layout_user_idx").on(t.userId)]);

export const userVisit = sqliteTable("user_visit", {
  id: text("id").primaryKey(), // the user's id
  userId: text("user_id").notNull(),
  last: json<VisitSnap>("last").notNull(),
  history: json<VisitSnap[]>("history").notNull(),
  visitAt: ts("visit_at").notNull(),
  viewedAt: ts("viewed_at"),
  cleared: json<VisitCleared>("cleared").notNull().default(sql`'{}'`),
  updatedAt: ts("updated_at").notNull(),
});

export const userTables = { notification, pushSubscription, userLayout, userVisit };
