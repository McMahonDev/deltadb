import { defineSchema } from "../../src/schema/index.ts";
import { mailTables } from "./schema.ts";

/** One user's whole mailbox = one scope (one Durable Object). */
export const mailSchema = defineSchema(mailTables);
