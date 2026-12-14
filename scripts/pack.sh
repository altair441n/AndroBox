#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${1:-${ROOT}/dist/AndroBox}"

if [[ ! -f "${ROOT}/plugin.json" || ! -d "${ROOT}/src" ]]; then
  echo "error: run from AndroBox repo (missing plugin.json or src/): ${ROOT}" >&2
  exit 1
fi

rm -rf "${DEST}"
mkdir -p "${DEST}"

cp "${ROOT}/plugin.json" "${ROOT}/package.json" "${ROOT}/package-lock.json" "${DEST}/"
rsync -a --exclude '.DS_Store' "${ROOT}/src/" "${DEST}/src/"

(
  cd "${DEST}"
  npm ci --omit=dev
  rm -f package-lock.json
)

if [[ -d "${DEST}/.git" ]]; then
  echo "error: .git unexpectedly present in ${DEST}" >&2
  exit 1
fi

echo "OK: ${DEST}"
du -sh "${DEST}" "${DEST}/node_modules" "${DEST}/src"
