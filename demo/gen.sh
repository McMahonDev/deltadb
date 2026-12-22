#!/usr/bin/env bash
# Regenerates the demo's migrations after a change to schema.ts: drizzle-kit for the SQL, then deltadb's generated module.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf drizzle generated.ts
npx drizzle-kit generate --config drizzle.config.ts --name demo_init
node --experimental-transform-types --no-warnings ../bin/deltadb.ts generate --config deltadb.config.ts
