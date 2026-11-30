#!/bin/bash
# 第 6 步真实 WebKit 验证：bash scripts/step6-probe.sh pagetools|host
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:?用法：step6-probe.sh pagetools|host}"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/cv-step6-probe.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
mygo build -skip-dmg -o "$scratch" ./cmd/probe
"$scratch/darwin-$(go env GOARCH)/CV-Probe.app/Contents/MacOS/CV-Probe" -mode "$mode"
