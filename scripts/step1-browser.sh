#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d "${TMPDIR:-/tmp}/cv-step1-browser.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
mygo build -skip-dmg -o "$scratch" ./cmd/probe
probe="$scratch/darwin-$(go env GOARCH)/CV-Probe.app/Contents/MacOS/CV-Probe"
run="$(basename "$scratch")"
"$probe" -mode seed -run "$run"
"$probe" -mode restart -run "$run"
"$probe" -mode browser -run "$run-dom"
