/** Server-side rules. Imported by the hub only, never by a client bundle. */
import { defineRules } from "../src/schema/index.ts";
import { schema } from "./schema.ts";

export const rules = defineRules(schema, {
  card: {
    read: true,                      // every member of the board reads every card
    clientWrites: true,
    writable: ["title", "status", "assignee", "created_by"],
    // conflict: default "reject": a write based on a row that has since changed is refused
    policy: (c) => {
      if (c.op === "i") return c.after!.created_by === c.principal.userId ? true : "created_by must be you";
      if (c.op === "d") return c.before!.created_by === c.principal.userId || c.principal.role === "admin" ? true : "only the creator can delete a card";
      return true;
    },
  },
});
