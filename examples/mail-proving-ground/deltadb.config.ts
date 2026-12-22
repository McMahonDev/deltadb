import { defineConfig } from "../../src/cli.ts";
import { mailSchema } from "./index.ts";
export default defineConfig({ drizzleDir: "./drizzle", out: "./generated/mail.ts", importFrom: "../../../src/core/migrate.ts", schema: mailSchema });
