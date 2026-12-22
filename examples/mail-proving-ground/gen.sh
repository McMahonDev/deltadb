#!/usr/bin/env bash
# Regenerates the mail migrations: drizzle-kit for the tables, then the hand-written FTS5 migration (fts.sql, a custom migration),
# then deltadb's generated artifacts. Run after changing schema.ts.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf drizzle generated
npx drizzle-kit generate --config drizzle.config.ts --name mail_init
npx drizzle-kit generate --config drizzle.config.ts --custom --name mail_fts
cp fts.sql drizzle/0001_mail_fts.sql
node --experimental-transform-types --no-warnings ../../bin/deltadb.ts generate --config deltadb.config.ts
