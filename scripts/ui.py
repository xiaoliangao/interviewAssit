"""在开着的 App 主窗口里操作（测试用，12-01 加）。App 要以 CV_UI_DRIVE=1 启动：

    open --env CV_UI_DRIVE=1 build/darwin-arm64/CV.app

用法（python3 -I scripts/ui.py …）：
    go '#/settings/usage'            跳到某个页面
    click 文字 [范围选择器]           点按钮、链接、标签页（先滚到视野里并闪一下框）
    fill 占位符或名称 文字            填输入框（按 placeholder、aria-label 或选择器找）
    key j --meta                      按快捷键（--meta、--shift、--alt、--ctrl）
    wait 文字 [秒]                    等页面出现某段文字，返回 true / false
    has 文字                          页面上现在有没有这段文字
    eval '脚本'                       在页面里执行脚本，可 await，return 的值打印出来
    shot /绝对路径.png                主窗口截图
    site-outline                      读取前台站点浮层和聊天区的结构
    memory [--heap]                   查看 Go 内存和页面进程，可另存 heap.pprof 到临时目录
    close                             关掉主窗口，App 留在菜单栏
"""

import json
import os
import socket
import sys

# App 用 CV_DATA_DIR 换了数据目录时，跟着去那里找
SOCKET = os.path.join(os.environ.get("CV_DATA_DIR") or os.path.expanduser("~/Library/Application Support/CV"), "app.sock")


def call(method, params):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
        conn.settimeout(200)
        conn.connect(SOCKET)
        conn.sendall((json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}) + "\n").encode())
        data = b""
        while not data.endswith(b"\n"):
            chunk = conn.recv(65536)
            if not chunk:
                break
            data += chunk
    if not data:
        sys.exit("App 断开了连接（没以 CV_UI_DRIVE=1 启动，或超时）")
    response = json.loads(data)
    if "error" in response:
        sys.exit(f"{response['error']['message']}（{response['error']['code']}）")
    return response.get("result")


def run(script):
    return call("ui.eval", {"script": script})


# 找元素：可点的元素按文字或 aria-label 精确匹配，只要看得见的；找到后滚到中间、闪一下朱红框
FIND = """
const want = %s, scope = %s;
const root = scope ? document.querySelector(scope) : document;
if (!root) return null;
const pick = [...root.querySelectorAll('button, a, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="radio"], [role="switch"], [role="checkbox"], label, summary')]
  .filter((el) => el.offsetParent !== null || el.getClientRects().length > 0)
  .find((el) => el.innerText.trim() === want || el.getAttribute("aria-label") === want);
"""
FLASH = """
pick.scrollIntoView({ block: "center", behavior: "smooth" });
await new Promise((r) => setTimeout(r, 350));
const before = pick.style.outline, offset = pick.style.outlineOffset;
pick.style.outline = "2px solid #e0533d"; pick.style.outlineOffset = "2px";
await new Promise((r) => setTimeout(r, 500));
pick.style.outline = before; pick.style.outlineOffset = offset;
"""


def main(args):
    if not args:
        sys.exit(__doc__)
    command, rest = args[0], args[1:]
    if command == "go":
        result = run(f"location.hash = {json.dumps(rest[0])}; await new Promise((r) => setTimeout(r, 600)); return location.hash")
    elif command == "click":
        scope = json.dumps(rest[1]) if len(rest) > 1 else "null"
        result = run(FIND % (json.dumps(rest[0]), scope) + "if (!pick) return false;" + FLASH + "pick.click(); await new Promise((r) => setTimeout(r, 300)); return true")
    elif command == "fill":
        name, text = rest[0], rest[1]
        result = run(f"""
const name = {json.dumps(name)};
const el = [...document.querySelectorAll('input, textarea')].find((e) => e.placeholder === name || e.getAttribute("aria-label") === name)
  || document.querySelector(name);
if (!el) return false;
el.scrollIntoView({{ block: "center" }}); el.focus();
const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
Object.getOwnPropertyDescriptor(proto, "value").set.call(el, {json.dumps(text)});
el.dispatchEvent(new Event("input", {{ bubbles: true }}));
await new Promise((r) => setTimeout(r, 200));
return true""")
    elif command == "key":
        flags = {f: f"--{f}" in rest for f in ("meta", "shift", "alt", "ctrl")}
        result = run(f"""
const target = document.activeElement || document.body;
target.dispatchEvent(new KeyboardEvent("keydown", {{ key: {json.dumps(rest[0])}, metaKey: {str(flags['meta']).lower()},
  shiftKey: {str(flags['shift']).lower()}, altKey: {str(flags['alt']).lower()}, ctrlKey: {str(flags['ctrl']).lower()}, bubbles: true }}));
await new Promise((r) => setTimeout(r, 300));
return true""")
    elif command == "wait":
        seconds = float(rest[1]) if len(rest) > 1 else 10
        result = run(f"""
const end = Date.now() + {seconds * 1000};
while (Date.now() < end) {{
  if (document.body.innerText.includes({json.dumps(rest[0])})) return true;
  await new Promise((r) => setTimeout(r, 200));
}}
return false""")
    elif command == "has":
        result = run(f"return document.body.innerText.includes({json.dumps(rest[0])})")
    elif command == "eval":
        result = run(rest[0])
    elif command == "shot":
        result = call("ui.shot", {"path": rest[0]})
    elif command == "site-outline":
        result = call("ui.site_outline", {})
    elif command == "memory":
        result = call("ui.memory", {"heap": "--heap" in rest})
    elif command == "close":
        result = call("ui.close", {})
    else:
        sys.exit(__doc__)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1:])
