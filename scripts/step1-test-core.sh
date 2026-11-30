#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d "${TMPDIR:-/tmp}/cv-step1-test-core.XXXXXX")
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT
mkdir "$scratch/web"
cp cmd/probe/testcore.html "$scratch/web/index.html"
bun build pagescripts/testcore-probe.ts --outfile "$scratch/web/testcore.js" >/dev/null
go build -o "$scratch/core" ./cmd/app
"$scratch/core" --step1-test-core "$scratch/web" >"$scratch/address" &
pid=$!
for ((i=0; i<100; i++)); do
  if [[ -s "$scratch/address" ]]; then break; fi
  kill -0 "$pid"
  sleep .1
done
read -r address <"$scratch/address"
if [[ ${1:-} == "--serve" ]]; then
  echo "$address"
  wait "$pid"
else
  chrome=${CV_STEP1_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}
  "$chrome" --headless --no-first-run --disable-background-networking \
    --user-data-dir="$scratch/chrome" --dump-dom --virtual-time-budget=5000 \
    "$address" >"$scratch/dom" 2>"$scratch/chrome.log" || {
      cat "$scratch/chrome.log" >&2
      exit 1
    }
  grep -o 'MYGO-12 PASS[^<]*' "$scratch/dom" || { cat "$scratch/dom" >&2; exit 1; }
fi
