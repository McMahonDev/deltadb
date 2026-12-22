import { defineConfig } from "../../src/cli.ts";
import { sportSchema } from "./index.ts";
export default defineConfig({ drizzleDir: "./drizzle/sport", out: "./generated/sport.ts", importFrom: "../../../src/core/migrate.ts", swiftOut: "./generated/SportTypes.swift", schema: sportSchema });
