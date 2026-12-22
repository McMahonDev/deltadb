#!/usr/bin/env bash
# Builds and runs the Swift capture spike. This machine has libsqlite3.so.0 but no libsqlite3-dev: link through a symlink dir (as livesync does).
set -euo pipefail
cd "$(dirname "$0")"
LIBDIR="$(pwd)/.build-lib"
mkdir -p "$LIBDIR"
SO="$(ls /usr/lib/*/libsqlite3.so.0 /usr/lib/libsqlite3.so.0 2>/dev/null | head -1 || true)"
if [ -n "$SO" ] && [ ! -e "$LIBDIR/libsqlite3.so" ]; then ln -s "$SO" "$LIBDIR/libsqlite3.so"; fi
swift build -c release -Xlinker -L"$LIBDIR" 2>&1 | tail -15
swift run -c release -Xlinker -L"$LIBDIR" CaptureSpike ../../conformance/capture/
