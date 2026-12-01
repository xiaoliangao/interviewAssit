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
# 第 12 步：自检用的 GitHub 令牌、夹具仓库里编造的密钥、夹具 .env 的内容；第 13 步：自检用的 Jev 密钥。
# 第 13 步的实时语音不经假模型服务，快嘴收到的指令在 realtime.jsonl，一起扫。
touch "$out/realtime.jsonl"
for s in '199 0000 0001' '19900000001' 'canary@example.invalid' '金丝雀甲' \
  'github_pat_fake_step12_fixture' 'ghp_NotARealTokenOnlyForFakeFixture12345' 'env-file-content-must-never-be-sent' \
  'jev_fake_step13_fixture'; do
  n=$(cat "$out/requests.jsonl" "$out/realtime.jsonl" | grep -c -- "$s" || true)
  echo "「${s}」出现 ${n} 次"
  leaks=$((leaks + n))
done
echo "截图和数据在 ${out}"
[ "$leaks" -eq 0 ]
