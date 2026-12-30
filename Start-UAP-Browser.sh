#!/usr/bin/env sh
# Explicit temporary local demo + normal browser handoff; no install/deploy.
set -eu
CDPATH= cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Node.js 22.13+ gerekli; docs/QUICKSTART_LOCAL_TR.md dosyasina bakin.' >&2
  exit 1
fi
exec node scripts/launch-local.mjs --temporary-owner --open-browser
