/** The demo's whole data model: one shared board of cards. Drizzle (sqlite-core) is the single source of truth. */
import { sql } from "drizzle-orm";
import { check, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";
import { defineSchema } from "../src/schema/index.ts";

export const card = sqliteTable("card", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  status: text("status").notNull().default("open"),
  assignee: text("assignee"),
  createdBy: text("created_by").notNull(),
}, (t) => [
  unique("card_title").on(t.title),
  check("card_title_nonempty", sql`length(${t.title}) > 0`),
  check("card_status", sql`${t.status} in ('open','doing','done')`),
]);

export const schema = defineSchema({ card });
