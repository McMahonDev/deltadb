import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
export const team = sqliteTable("team", { id: text("id").primaryKey(), name: text("name").notNull().default("unnamed") });
export const member = sqliteTable("member", {
  id: text("id").primaryKey(),
  teamId: text("team_id").notNull().references(() => team.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  score: integer("score").notNull().default(0),
  nick: text("nick"),
});
