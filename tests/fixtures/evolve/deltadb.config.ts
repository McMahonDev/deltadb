import { defineConfig } from "../../../src/cli.ts";
import { schema } from "./schema.ts";
export default defineConfig({ drizzleDir: "./drizzle", out: "./generated.ts", importFrom: "../../../src/core/migrate.ts", schema });
