/** Rules for the user scope: everything in it belongs to one person. */
import { defineRules, eq } from "../../src/schema/index.ts";
import { userSchema } from "./index.ts";

const mine = (p: { userId: string }) => eq("user_id", p.userId);
export const userRules = defineRules(userSchema, {
  notification: {
    read: mine, clientWrites: true,
    policy: (c) => (c.op !== "u" ? "notifications are written by the server" : Object.keys(c.after!).every((k) => k === "read_at" || JSON.stringify(c.before![k]) === JSON.stringify(c.after![k])) ? true : "you can only mark a notification read"),
  },
  user_layout: { read: mine, clientWrites: true, policy: (c) => ((c.after ?? c.before!).user_id === c.principal.userId ? true : "not yours") },
  user_visit: { read: mine, clientWrites: true, policy: (c) => ((c.after ?? c.before!).user_id === c.principal.userId ? true : "not yours") },
  // push_subscription: server-only
});
