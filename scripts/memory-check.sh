#!/usr/bin/env bash
# BRW-15：真 App 内存（App 加它名下的 WebKit 进程）跑三次取最大，再看安装包大小。
# 先 bun run build。用法：bash scripts/memory-check.sh
set -euo pipefail
cd "$(dirname "$0")/.."
app="build/darwin-$(go env GOARCH)/CV.app"
dmg=$(ls build/darwin-"$(go env GOARCH)"/cv-*.dmg | head -1)
log=$(mktemp /tmp/cv-memory.XXXXXX)
for i in 1 2 3; do
  dir=$(mktemp -d /tmp/cv-memory-run.XXXXXX)
  "$app/Contents/MacOS/CV" --memory-check "$dir" 2>/dev/null | grep '^MYGO-16' >>"$log" || true
  rm -rf "$dir"
done
mb() { awk -v b="$1" 'BEGIN { printf "%.0f", b / 1048576 }'; }
for state in tray main; do
  max=$(grep "MYGO-16 $state " "$log" | sed 's/.*total_bytes=\([0-9]*\).*/\1/' | sort -n | tail -1)
  limit=$([ "$state" = tray ] && echo 150 || echo 400)
  runs=$(grep -c "MYGO-16 $state " "$log" || true)
  echo "BRW-15 ${state}：${runs} 次里最大 $(mb "${max:-0}") MB（上限 ${limit} MB）"
done
installed=$(find "$app" -type f -exec stat -f '%z' {} + | awk '{ t += $1 } END { print t }')
echo "BRW-15 安装包：压缩后 $(mb "$(stat -f '%z' "$dmg")") MB（上限 50），装好后 $(mb "$installed") MB（上限 150）"
rm -f "$log"
