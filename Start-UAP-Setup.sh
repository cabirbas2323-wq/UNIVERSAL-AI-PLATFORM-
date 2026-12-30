#!/usr/bin/env sh
set -eu
CDPATH= cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Node.js 22.13 veya yenisi gerekli.' 'Resmi indirme: https://nodejs.org/en/download' 'Kurulumdan sonra yeni terminal acip bu dosyayi yeniden calistirin.' >&2
  exit 1
fi
exec node scripts/local-setup-guide.mjs
