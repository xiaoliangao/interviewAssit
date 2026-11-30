#!/bin/bash
# 打包 App（.app 和 .dmg）。随附的 Typst、文字识别小工具、隐藏页面由 prepare-res.sh 放进 .res/。
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/prepare-res.sh
mygo build -sign - "$@"
