import { defineConfig } from "../../src/cli.ts";
import { userSchema } from "./index.ts";
export default defineConfig({ drizzleDir: "./drizzle/user", out: "./generated/user.ts", importFrom: "../../../src/core/migrate.ts", swiftOut: "./generated/UserTypes.swift", schema: userSchema });
