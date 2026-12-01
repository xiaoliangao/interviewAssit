#!/bin/bash
# 第 9 步真实 WebKit 验证：bash scripts/step9-probe.sh A（网申助手）| B（BOSS 打招呼）
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  A) mode=apply ;;
  B) mode=greet ;;
  *) echo "用法：bash scripts/step9-probe.sh A|B" >&2; exit 2 ;;
esac
scratch=$(mktemp -d "${TMPDIR:-/tmp}/cv-step9-probe.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
mygo build -skip-dmg -o "$scratch" ./cmd/probe
"$scratch/darwin-$(go env GOARCH)/CV-Probe.app/Contents/MacOS/CV-Probe" -mode "$mode"
