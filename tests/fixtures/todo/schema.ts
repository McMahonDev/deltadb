/** A small app-agnostic fixture schema used by the library's own tests: lists with tasks (FK, UNIQUE, CHECK), a last-write-wins table, a server-only table. */
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";
import { defineSchema } from "../../../src/schema/index.ts";

export const list = sqliteTable("list", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  name: text("name").notNull(),
  archived: integer("archived").notNull().default(0),
});

export const task = sqliteTable("task", {
  id: text("id").primaryKey(),
  listId: text("list_id").notNull().references(() => list.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull(),
  title: text("title").notNull(),
  done: integer("done").notNull().default(0),
  assignee: text("assignee"),
  qty: integer("qty").notNull().default(0),
}, (t) => [
  index("task_list").on(t.listId),
  unique("task_list_title").on(t.listId, t.title),
  check("task_title_nonempty", sql`length(${t.title}) > 0`),
  check("task_qty_nonneg", sql`${t.qty} >= 0`),
]);

/** last-write-wins: free text where the last arrival wins */
export const note = sqliteTable("note", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  body: text("body").notNull().default(""),
  color: text("color"),
});

/** server-only: no read rule, never synced to clients */
export const audit = sqliteTable("audit", {
  id: text("id").primaryKey(),
  what: text("what").notNull(),
});

export const schema = defineSchema({ list, task, note, audit });
