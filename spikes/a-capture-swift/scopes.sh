#!/usr/bin/env bash
# Native scope overhead: N SQLite files vs one, system SQLite, same schema and rows as the web spike. One fresh process per configuration (RSS is per process).
set -euo pipefail
cd "$(dirname "$0")"
LIBDIR="$(pwd)/.build-lib"; mkdir -p "$LIBDIR"
SO="$(ls /usr/lib/*/libsqlite3.so.0 /usr/lib/libsqlite3.so.0 2>/dev/null | head -1 || true)"
if [ -n "$SO" ] && [ ! -e "$LIBDIR/libsqlite3.so" ]; then ln -s "$SO" "$LIBDIR/libsqlite3.so"; fi
swift build -c release -Xlinker -L"$LIBDIR" --product ScopeSpike 2>&1 | grep -E "error|Compiling|Build" | tail -3
BIN="$(swift build -c release -Xlinker -L"$LIBDIR" --show-bin-path)/ScopeSpike"
for w in 1 3 10 single; do "$BIN" ../../ "$w" 2>&1 | grep -v "^warning: safeExec"; done
