#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d "${TMPDIR:-/tmp}/cv-step1-ocr.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
app=${1:-build/darwin-$(go env GOARCH)/CV.app}
if [[ $# -eq 0 ]]; then
  bash scripts/build-step1-macos.sh -skip-dmg
fi
bin="$app/Contents/Resources/bin"
codesign --verify --strict --deep "$app"
codesign -dv "$bin/cv-vision-ocr" 2>&1 | sed -n '/^Signature=/p' | grep -x 'Signature=adhoc'
"$bin/typst" compile --ppi 144 native/visionocr/sample.typ "$scratch/sample.png"
"$app/Contents/MacOS/CV" --step1-ocr "$scratch/sample.png"
