#!/bin/bash
# 准备随 App 打包的 Typst、系统 OCR 辅助程序和 PDF 回读页面。
# 用法：prepare-res.sh [darwin/arm64|darwin/amd64|windows/amd64] [资源输出目录]
set -euo pipefail
cd "$(dirname "$0")/.."

target=${1:-$(go env GOOS)/$(go env GOARCH)}
resources=${2:-.res}
if [ "$target" = windows/amd64 ] && [ "$#" -lt 2 ]; then
	resources=.res/windows-amd64
fi
mkdir -p "$resources/bin" "$resources/hidden"

check_sha256() {
	if command -v sha256sum >/dev/null; then
		printf '%s  %s\n' "$1" "$2" | sha256sum -c -
	else
		printf '%s  %s\n' "$1" "$2" | shasum -a 256 -c -
	fi
}

prepare_windows_typst() (
	dir=third_party/typst/0.15.1-windows-amd64
	asset=typst-x86_64-pc-windows-msvc
	# ZIP 摘要见 https://github.com/typst/typst/releases/expanded_assets/v0.15.1
	zip_sha=19ce3551153c2fe7ee9fa2f95208310c8f4d3209fedb699e0333faf8913f6736
	exe_sha=081217a463adb006f8894b44227fe4b9c9e91fc85f5463d5948e8370db9bb31e
	if [ ! -f "$dir/LICENSE" ] || [ ! -f "$dir/NOTICE" ] || ! check_sha256 "$exe_sha" "$dir/typst.exe" >/dev/null 2>&1; then
		mkdir -p "$dir"
		tmp=$(mktemp -d "$dir/.download.XXXXXX")
		trap 'rm -rf "$tmp"' EXIT
		curl --fail --location --retry 2 --retry-all-errors --silent --show-error \
			--output "$tmp/$asset.zip" \
			"https://github.com/typst/typst/releases/download/v0.15.1/$asset.zip"
		check_sha256 "$zip_sha" "$tmp/$asset.zip"
		for name in typst.exe LICENSE NOTICE; do
			unzip -p "$tmp/$asset.zip" "$asset/$name" > "$tmp/$name"
		done
		check_sha256 "$exe_sha" "$tmp/typst.exe"
		chmod 755 "$tmp/typst.exe"
		mv -f "$tmp/LICENSE" "$tmp/NOTICE" "$tmp/typst.exe" "$dir/"
	fi
	cp -p "$dir/typst.exe" "$resources/bin/"
	cp -p "$dir/LICENSE" "$resources/bin/Typst-LICENSE.txt"
	cp -p "$dir/NOTICE" "$resources/bin/Typst-NOTICE.txt"
)

case "$target" in
	darwin/arm64|darwin/amd64)
		arch=${target#*/}
		typst="third_party/typst/0.15.1-darwin-$arch/typst"
		if [ ! -x "$typst" ]; then
			echo "缺少 $typst，请从 Typst 的 GitHub 发布页下载 0.15.1 并核对 SHA-256。" >&2
			exit 1
		fi
		cp -p "$typst" "$resources/bin/typst"
		ocr="$resources/bin/cv-vision-ocr"
		swiftarch=$arch
		if [ "$arch" = amd64 ]; then swiftarch=x86_64; fi
		if [ ! -x "$ocr" ] || [ native/visionocr/main.swift -nt "$ocr" ]; then
			swiftc -O -target "$swiftarch-apple-macos14" native/visionocr/main.swift -o "$ocr"
		fi
		web_target=safari17
		;;
	windows/amd64)
		prepare_windows_typst
		web_target=chrome99
		;;
	*)
		echo "不支持的资源目标 $target。" >&2
		exit 2
		;;
esac

bun x esbuild web/hidden/pdfread-page.ts --bundle --format=esm --platform=browser \
	--target="$web_target" --outfile="$resources/hidden/pdfread.js" --log-level=warning
cp node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs "$resources/hidden/pdf.worker.mjs"
cp web/hidden/index.html "$resources/hidden/index.html"
