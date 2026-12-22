#!/usr/bin/env bash
# Regenerates drizzle/ from schema/step0..3 exactly as a developer would (edit schema.ts, `drizzle-kit generate`).
set -euo pipefail
cd "$(dirname "$0")"
rm -rf drizzle schema.ts
for n in 0 1 2 3; do
  cp schema/step$n.ts schema.ts
  ../../node_modules/.bin/drizzle-kit generate --config drizzle.config.ts --name step$n
done
