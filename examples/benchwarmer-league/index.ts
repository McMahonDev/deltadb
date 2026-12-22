import { defineSchema } from "../../src/schema/index.ts";
import { leagueTables } from "./schema.ts";
import { sportTables } from "./sport-schema.ts";
import { userTables } from "./user-schema.ts";

/** One league = one scope (one Durable Object). */
export const leagueSchema = defineSchema(leagueTables);
/** One user = one scope. */
export const userSchema = defineSchema(userTables);
/** One sport = one scope: the read-only reference data (players, games, stats). */
export const sportSchema = defineSchema(sportTables);
