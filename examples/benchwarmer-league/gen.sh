#!/usr/bin/env bash
# Regenerates migrations (drizzle-kit) and deltadb's generated artifacts for the three scopes (league, user, sport). Run after changing schema.ts / user-schema.ts.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf drizzle generated
npx drizzle-kit generate --config drizzle.league.config.ts --name league_init
npx drizzle-kit generate --config drizzle.user.config.ts --name user_init
npx drizzle-kit generate --config drizzle.sport.config.ts --name sport_init
node --experimental-transform-types --no-warnings ../../bin/deltadb.ts generate --config deltadb.league.config.ts
node --experimental-transform-types --no-warnings ../../bin/deltadb.ts generate --config deltadb.user.config.ts
node --experimental-transform-types --no-warnings ../../bin/deltadb.ts generate --config deltadb.sport.config.ts
