#!/bin/bash
# 第 8 步真实 WebKit 验证：bash scripts/step8-probe.sh collect
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "${1:-}" != collect ]]; then
    echo "用法：bash scripts/step8-probe.sh collect" >&2
    exit 2
fi
scratch=$(mktemp -d "${TMPDIR:-/tmp}/cv-step8-probe.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
mygo build -skip-dmg -o "$scratch" ./cmd/probe
"$scratch/darwin-$(go env GOARCH)/CV-Probe.app/Contents/MacOS/CV-Probe" -mode collect
