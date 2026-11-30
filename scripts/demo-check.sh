#!/usr/bin/env bash
# 第 3、4 步端到端自检：起本机假模型，在打包好的 App 里跑 --demo-check（一次性数据目录），
# 再扫一遍发出去的请求里有没有明文的电话和邮箱。用法：bash scripts/demo-check.sh [输出目录]
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:-$(mktemp -d /tmp/cv-demo.XXXXXX)}"
mkdir -p "$out"
port=8787
python3 -I scripts/fake-model.py "$port" "$out/requests.jsonl" &
fake=$!
trap 'kill $fake 2>/dev/null || true' EXIT
sleep 1
./build/darwin-arm64/CV.app/Contents/MacOS/CV --demo-check "$out" "http://127.0.0.1:$port/v1" >"$out/app.log" 2>&1 || true
cat "$out/report.md"
echo "## 发出去的请求"
leaks=0
for s in '199 0000 0001' '19900000001' 'canary@example.invalid' '金丝雀甲'; do
  n=$(grep -c -- "$s" "$out/requests.jsonl" || true)
  echo "「${s}」出现 ${n} 次"
  leaks=$((leaks + n))
done
echo "截图和数据在 ${out}"
[ "$leaks" -eq 0 ]
