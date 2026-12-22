#!/usr/bin/env bash
# Regenerates the evolving fixture: v1 (create), v2 (additive: new column), v3 (breaking: drizzle-kit rebuilds `team`, the parent of a cascading FK).
set -euo pipefail
cd "$(dirname "$0")"
rm -rf drizzle
for v in 1 2 3; do cp versions/v$v.ts schema.ts; npx drizzle-kit generate --name step$v >/dev/null; done
cat > schema.ts <<'EOS'
import { defineSchema } from "../../../src/schema/index.ts";
import { team, member } from "./versions/v3.ts";
export { team, member };
export const schema = defineSchema({ team, member });
EOS
cat > deltadb.config.ts <<'EOS'
import { defineConfig } from "../../../src/cli.ts";
import { schema } from "./schema.ts";
export default defineConfig({ drizzleDir: "./drizzle", out: "./generated.ts", importFrom: "../../../src/core/migrate.ts", schema });
EOS
node --experimental-transform-types --no-warnings ../../../bin/deltadb.ts generate --config deltadb.config.ts
