# 本机假模型服务（OpenAI 兼容 /v1/chat/completions，流式），只给 scripts/demo-check.sh 用：记下收到的每个请求。
import json, re, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG = sys.argv[2]

def text_of(m):
    c = m.get("content")
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return "".join(p.get("text", "") for p in c if isinstance(p, dict))
    return ""

class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        with open(LOG, "a") as f:
            f.write(json.dumps({"path": self.path, "body": body}, ensure_ascii=False) + "\n")
        msgs = body.get("messages", [])
        last = msgs[-1] if msgs else {}
        tools = [t["function"]["name"] for t in body.get("tools", [])]
        chunks, call = [], None
        # 上一步调的是哪个工具（看最后一条带 tool_calls 的助手消息）
        called = next((c["function"]["name"] for m in reversed(msgs) if m.get("role") == "assistant"
                       for c in (m.get("tool_calls") or [])), "")
        if last.get("role") == "tool":
            chunks = ["已记住，", "以后只约线上面试。"] if "memory" in called else ["已提出定时任务卡片，", "请在卡片上确认。"]
        elif "记住" in text_of(last) and any("memory_commit" in t for t in tools):
            # 第 5 步：你说「记住……」，助手调 memory.commit，原话片段取自你这条消息
            call = {"index": 0, "id": "call_m", "type": "function",
                    "function": {"name": "memory_commit", "arguments": json.dumps({"action": "remember", "quote": "以后只约线上面试", "attr": "pref.interview", "content": "只约线上面试", "send_form": "面试只约线上"}, ensure_ascii=False)}}
        elif "定时" in text_of(last) and any("schedule" in t for t in tools):
            name = next(t for t in tools if "schedule" in t)
            call = {"index": 0, "id": "call_1", "type": "function",
                    "function": {"name": name, "arguments": json.dumps({"title": "每天 8 点采集岗位", "rule": "daily 08:00", "task_kind": "jobs.collect", "params": {}}, ensure_ascii=False)}}
        elif any("切成待确认的草稿" in text_of(m) for m in msgs):
            # 第 7 步建档：按 democheck_setup.go 里那份旧简历原样切分；最后一条实习要点故意改写过，应当被丢掉
            src = "".join(text_of(m) for m in msgs if m.get("role") == "user")
            name = re.search(r"⟦NAME_[0-9]+⟧", src)
            c = lambda label, text, inv="": {"label": label, "text": text, **({"involvement": inv} if inv else {})}
            out = {"experiences": [
                {"kind": "work", "title": "后端开发实习生", "org": "美团", "period": "2025.07–2025.10", "claims": [
                    c("读写分离改造", "参与订单服务读写分离改造，实现读写路由与主从延迟下的读一致性兜底", "member"),
                    c("Kafka 削峰", "用 Kafka 做下单削峰，高峰期下单接口不再超时"),
                    c("订单服务压测", "用 JMeter 阶梯压测下单接口，定位库存扣减的行锁竞争，峰值吞吐从 1.2k QPS 提到 4k QPS", "member"),
                    c("压测成果", "通过压测把下单吞吐提升到原来的三倍多")]},
                {"kind": "project", "title": "校园二手交易平台", "period": "2024", "claims": [
                    c("校园二手交易平台", "商品搜索与下单服务，Redis 缓存热门商品，服务日活 2000 的校园用户", "lead")]},
                {"kind": "project", "title": "分布式 KV 存储（课程设计）", "period": "2024", "claims": [
                    c("分布式 KV 存储", "实现 Raft 选主与日志复制")]},
                {"kind": "award", "title": "ACM-ICPC 区域赛铜牌", "period": "2023", "claims": [
                    c("ACM 区域赛铜牌", "ACM-ICPC 区域赛铜牌")]},
            ], "registry": ([{"key": "profile.name", "value": name.group(0)}] if name else []) + [
                {"key": "edu[0].school", "value": "北京邮电大学"},
                {"key": "edu[0].major", "value": "计算机科学与技术"},
                {"key": "edu[0].degree", "value": "本科"},
                {"key": "edu[0].start", "value": "2023.09"},
                {"key": "edu[0].end", "value": "2027.06"},
            ]}
            reply = json.dumps(out, ensure_ascii=False)
            chunks = [reply[i:i + 40] for i in range(0, len(reply), 40)]
        else:
            said = text_of(last)
            reply = "收到。你刚才说的是：" + said
            chunks = [reply[i:i + 5] for i in range(0, len(reply), 5)]  # 故意把占位符切开
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        def send(obj):
            self.wfile.write(("data: " + json.dumps(obj, ensure_ascii=False) + "\n\n").encode())
            self.wfile.flush()
        base = {"id": "chatcmpl-fake", "object": "chat.completion.chunk", "created": 0, "model": body.get("model", "fake")}
        send({**base, "choices": [{"index": 0, "delta": {"role": "assistant", "content": ""}, "finish_reason": None}]})
        for c in chunks:
            send({**base, "choices": [{"index": 0, "delta": {"content": c}, "finish_reason": None}]})
        if call:
            send({**base, "choices": [{"index": 0, "delta": {"tool_calls": [call]}, "finish_reason": None}]})
        send({**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls" if call else "stop"}]})
        send({**base, "choices": [], "usage": {"prompt_tokens": 1200, "completion_tokens": 30, "total_tokens": 1230}})
        self.wfile.write(b"data: [DONE]\n\n")

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
