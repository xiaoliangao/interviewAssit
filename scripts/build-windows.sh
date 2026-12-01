#!/bin/bash
# 用 MyGo 构建未签名的 Windows x64 应用、便携 ZIP 和可选的 NSIS 安装包。
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
cd "$root"

case "${1:-}" in
	"") set -- ;;
	--portable-only) set -- -skip-installer ;;
	*) echo '用法：scripts/build-windows.sh [--portable-only]' >&2; exit 2 ;;
esac
if [ ! -d node_modules ]; then
	bun install --frozen-lockfile
fi

stage=$(mktemp -d "${TMPDIR:-/tmp}/cv-win-build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
project="$stage/project"
mkdir -p "$project"
# MyGo 打包时生成绑定；在副本里做，避免重写正在编辑的 web/src/mygo.ts。
COPYFILE_DISABLE=1 tar --exclude='web/dist' --exclude='*/.build' --exclude='mygo_windows_*.syso' \
	-cf - go.mod go.sum mygo.config.ts package.json bun.lock tsconfig.json components.json \
	cmd internal native pagescripts resources skills web | tar -xf - -C "$project"
if [ "$(go env GOHOSTOS)" = windows ]; then
	(cd "$project" && bun install --frozen-lockfile)
else
	ln -s "$root/node_modules" "$project/node_modules"
fi

bash scripts/prepare-res.sh windows/amd64 "$project/.res"
mkdir -p "$project/resources/windows"
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' \
	-o "$project/resources/windows/cv-cli.exe" ./cmd/cli
cat > "$project/resources/windows/README-Windows.txt" <<'EOF'
CV Windows x64

如使用便携版，先解压整个 ZIP，再打开 CV.exe。
如使用安装包，运行 cv-setup 安装程序，再从开始菜单打开 CV。
本次构建未签名。只有在确认文件来自你信任的发布者时，
才在 SmartScreen 界面点击「更多信息 → 仍要运行」。
如果 CV 提示缺少 WebView2，按提示打开微软下载页并安装 Evergreen 运行时。

在 PowerShell 中，从 CV.exe 所在目录运行 .\cv-cli.exe status，即可查询状态。
EOF

(
	cd "$project"
	# 绑定生成会经过 App 的入口，给它独立的一次性数据目录。
	export CV_DATA_DIR="$stage/data"
	if [ "$(go env GOHOSTOS)" = windows ]; then
		export CV_DATA_DIR="$(cygpath -aw "$CV_DATA_DIR")"
	fi
	if command -v mygo >/dev/null; then
		mygo build -platform windows/amd64 -o "$root/build" "$@"
	else
		bun run mygo build -platform windows/amd64 -o "$root/build" "$@"
	fi
)

out="$root/build/windows-amd64"
cd "$out"
for required in CV.exe cv-cli.exe bin/typst.exe hidden/pdfread.js hidden/pdf.worker.mjs hidden/index.html; do
	if [ ! -f "$required" ]; then
		echo "Windows 产物缺少 $required。" >&2
		exit 1
	fi
done

shopt -s dotglob nullglob
portable=()
for entry in *; do
	case "$entry" in
		*-setup-*.exe|*.zip) ;;
		*) portable+=("$entry") ;;
	esac
done
archive=cv-windows-amd64-portable.zip
if command -v zip >/dev/null; then
	zip -q -9 -r "$archive" "${portable[@]}"
else
	# Windows 10 1803 起自带支持 ZIP 的 BSD tar，Git Bash 的 tar 可能是 GNU tar。
	"$(cygpath -u "$WINDIR")/System32/tar.exe" -a -cf "$archive" "${portable[@]}"
fi

for entry in "$archive" *-setup-*.exe; do
	printf '%s %s bytes\n' "$entry" "$(wc -c < "$entry" | tr -d '[:space:]')"
done
find "${portable[@]}" -type f -exec sh -c 'for file do wc -c < "$file"; done' sh {} + |
	awk '{ bytes += $1 } END { printf "App and resources %.0f bytes\n", bytes }'
