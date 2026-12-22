#!/usr/bin/env bash
# Re-fetch the vendored SQLite amalgamation and verify it. Untrusted download: own empty temp dir, SHA3-256 checked against the value
# sqlite.org lists on https://sqlite.org/download.html for this exact file before anything is copied.
#   tools/fetch-sqlite.sh            download, verify, and compare with the vendored sqlite3.c / sqlite3.h (changes nothing)
#   tools/fetch-sqlite.sh --install  also replace the vendored files
set -euo pipefail
YEAR=2026; NUM=3550000; SHA3=d1ae05ff834bde94ce8d795034d3727ea12fae09711b96703539ba580b824214
HERE="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
curl -fsS -m 120 -o "$T/a.zip" "https://sqlite.org/$YEAR/sqlite-amalgamation-$NUM.zip"
GOT="$(python3 -I -c 'import hashlib,sys;print(hashlib.sha3_256(open(sys.argv[1],"rb").read()).hexdigest())' "$T/a.zip")"
[ "$GOT" = "$SHA3" ] || { echo "checksum mismatch: $GOT" >&2; exit 1; }
python3 -I -c 'import zipfile,sys;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$T/a.zip" "$T/x"
D="$T/x/sqlite-amalgamation-$NUM"
cmp "$D/sqlite3.c" "$HERE/Sources/CSQLite/sqlite3.c" && cmp "$D/sqlite3.h" "$HERE/Sources/CSQLite/include/sqlite3.h" && echo "vendored files match the verified download"
if [ "${1:-}" = "--install" ]; then cp "$D/sqlite3.c" "$HERE/Sources/CSQLite/sqlite3.c"; cp "$D/sqlite3.h" "$HERE/Sources/CSQLite/include/sqlite3.h"; echo installed; fi
