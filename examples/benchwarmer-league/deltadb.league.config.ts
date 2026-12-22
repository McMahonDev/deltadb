import { defineConfig } from "../../src/cli.ts";
import { leagueSchema } from "./index.ts";
export default defineConfig({ drizzleDir: "./drizzle/league", out: "./generated/league.ts", importFrom: "../../../src/core/migrate.ts", swiftOut: "./generated/LeagueTypes.swift", schema: leagueSchema });
