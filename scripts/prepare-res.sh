#!/bin/bash
# 准备随 App 打包的资源，放进 .res/（不进 git）。mygo dev 和 mygo build 前都要跑一次：
#   .res/bin/typst            随附的 Typst
#   .res/bin/cv-vision-ocr    文字识别小工具（Swift，Vision 框架）
#   .res/hidden/              隐藏页面：pdf.js 读 PDF（回读闸门用）
set -euo pipefail
cd "$(dirname "$0")/.."

arch=$(go env GOARCH)
mkdir -p .res/bin .res/hidden

typst="third_party/typst/0.15.1-darwin-$arch/typst"
if [ ! -x "$typst" ]; then
	echo "缺少 $typst：从 Typst 的 GitHub 发布页下载 0.15.1 并核对 sha256" >&2
	exit 1
fi
cp -p "$typst" .res/bin/typst

ocr=.res/bin/cv-vision-ocr
if [ ! -x "$ocr" ] || [ native/visionocr/main.swift -nt "$ocr" ]; then
	swiftc -O -target "$(uname -m)-apple-macos14" native/visionocr/main.swift -o "$ocr"
fi

bun x esbuild web/hidden/pdfread-page.ts --bundle --format=esm --platform=browser \
	--target=safari17 --outfile=.res/hidden/pdfread.js --log-level=warning
cp node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs .res/hidden/pdf.worker.mjs
cp web/hidden/index.html .res/hidden/index.html
