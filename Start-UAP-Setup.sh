#!/usr/bin/env sh
set -eu
CDPATH= cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Node.js 22.13+ gerekli. docs/LOCAL_SETUP_GUIDE_TR.md dosyasina bakin.' >&2
  exit 1
fi
exec node scripts/local-setup-guide.mjs
