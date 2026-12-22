/** Server-side rules for the todo fixture. Imported by the hub only, never by a client bundle. */
import { defineRules, eq, all, Reject } from "../../../src/schema/index.ts";
import { schema } from "./schema.ts";

const mine = (p: { userId: string; role: string }) => (p.role === "admin" ? all : eq("owner_id", p.userId));

export const rules = defineRules(schema, {
  list: {
    read: mine,
    clientWrites: true,
    writable: ["owner_id", "name", "archived"],
    policy: (c) => (c.op === "i" ? (c.after!.owner_id === c.principal.userId ? true : "you can only create your own lists") : c.before!.owner_id === c.principal.userId || c.principal.role === "admin" ? true : "not your list"),
  },
  task: {
    read: mine,
    clientWrites: true,
    writable: ["list_id", "owner_id", "title", "done", "assignee", "qty"],
    policy: (c) => (c.op === "i" && c.after!.owner_id !== c.principal.userId ? "you can only create your own tasks" : true),
    // derived write in the same commit: finishing a task bumps an audit counter; a task titled "boom" aborts the whole batch
    onWrite: (c) => {
      if (c.after?.title === "boom") throw new Reject("policy", "the title boom is not allowed");
      if (c.op === "u" && c.after && c.before && c.after.done === 1 && c.before.done === 0) c.db.run(`INSERT INTO audit(id, what) VALUES (?, ?)`, [`done:${c.after.id}`, `task ${c.after.id} finished`]);
    },
  },
  note: { read: mine, clientWrites: true, conflict: "lww" },
  audit: {},
});
