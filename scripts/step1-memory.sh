#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
arch="$(go env GOARCH)"
if [[ $# -eq 0 ]]; then
  bash scripts/build-step1-macos.sh
fi
app=${1:-build/darwin-$arch/CV.app}
dmg=${2:-build/darwin-$arch/cv-0.1.0-$arch.dmg}
installed=$(find "$app" -type f -exec stat -f '%z' {} + | awk '{ total += $1 } END { printf "%.0f", total }')
compressed=$(stat -f '%z' "$dmg")
printf 'MYGO-16 install_bytes=%s dmg_bytes=%s\n' "$installed" "$compressed"
"$app/Contents/MacOS/CV" --step1-memory
