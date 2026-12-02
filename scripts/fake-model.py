# 本机假模型服务（OpenAI 兼容 /v1/chat/completions，流式），只给 scripts/demo-check.sh 用：记下收到的每个请求。
import importlib.util, json, pathlib, re, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG = sys.argv[2]

# 第 10、11 步各模块的假回复放在 scripts/fake_model/*.py，每个文件一个
# handle(system, msgs, tools) -> None | {"text": str} | {"tool": {"name": str, "arguments": dict}}。
# 按文件名顺序问，第一个不返回 None 的生效；都不认就走下面的老规则。（-I 运行，按路径显式加载。）
PLUGINS = []
for path in sorted((pathlib.Path(__file__).resolve().parent / "fake_model").glob("*.py")):
    spec = importlib.util.spec_from_file_location("fake_model_" + path.stem, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    PLUGINS.append(mod.handle)
    if path.stem == "jev":
        jev = mod

def text_of(m):
    c = m.get("content")
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return "".join(p.get("text", "") for p in c if isinstance(p, dict))
    return ""


def jd_of(msgs):
    # 打分和解析把 JD 放在 {"external_jd": "..."} 这一段里；几段 JSON 首尾相接，按键找出字符串值
    src = "".join(text_of(m) for m in msgs if m.get("role") == "user")
    i = src.find('"external_jd":')
    if i < 0:
        return ""
    val, _ = json.JSONDecoder().raw_decode(src[i + len('"external_jd":'):].lstrip())
    return val

def json_key(msgs, key):
    # 用户消息是几段首尾相接的 JSON；按键找出它的值（找不到返回 None）
    src = "".join(text_of(m) for m in msgs if m.get("role") == "user")
    i = src.find('"' + key + '":')
    if i < 0:
        return None
    val, _ = json.JSONDecoder().raw_decode(src[i + len(key) + 3:].lstrip())
    return val

def tailor_draft(sections):
    # 第 9 步起草：要点照抄，只改两行——读写分离那行换个说法（浅灰底），压测那行加一个没有出处的数字（朱红）
    lines = []
    for sec in sections or []:
        for ln in sec.get("lines", []):
            text, op = ln.get("text", ""), "keep"
            if "读写分离" in text:
                text, op = "参与订单服务读写分离改造：实现读写路由，并为主从延迟设计读一致性兜底", "reword"
            elif "JMeter" in text:
                text, op = "用 JMeter 阶梯压测下单接口，定位库存扣减的行锁竞争，峰值吞吐提到 4k QPS，P99 降到 200ms", "reword"
            lines.append({"id": ln["id"], "text": text, "claim_codes": ln.get("claim_codes") or [ln["id"]], "op": op})
    return {"lines": lines, "summary": [], "skills": []}

def first(pattern, text):
    m = re.search(pattern, text)
    return m.group(0) if m else ""

def parse_jd(jd):
    # 第 8 步 R 解析 JD：按原文逐项取，quote 都是原文里连续的一段
    out = {}
    m = re.search(r"(20[0-9]{2}) ?届", jd)
    if m:
        out["graduation"] = {"value": [int(m.group(1))], "quote": m.group(0)}
    m = re.search(r"(本科|硕士|博士)及以上", jd)
    if m:
        out["degree"] = {"value": m.group(1), "quote": m.group(0)}
    if "计算机相关专业" in jd:
        out["majors"] = {"value": ["计算机相关专业"], "quote": "计算机相关专业", "vague": True}
    line = first(r"熟悉[^\n。]*", jd)
    skills = [k for k in ["Go", "Java", "MySQL", "Redis", "Kafka", "消息队列"] if k in line]
    if skills:
        out["skills"] = {"value": skills, "quote": line}
    tags = [k for k in ["大小周", "抗压"] if k in jd]
    if tags:
        out["tags"] = {"value": tags, "quote": first(r"[^\n。]*大小周[^\n。]*|[^\n。]*抗压[^\n。]*", jd)}
    return out

def score_jd(jd, src):
    # 第 8 步 R 打分：简历模式按 JD 里写到的技能引用经历要点编号；目标模式没有偏好，公司类型未知
    if '"mode":"target"' in src:
        return {"dimensions": {"company_type": {"score": None, "reason": "没有公司类型偏好"}}}
    codes = re.findall(r'"code":"(E[0-9]+)","kind":"[a-z]+","text":"([^"]*)"', src)
    pick = lambda *words: [c for c, t in codes if any(w in t for w in words)][:2]
    skill_line = first(r"熟悉[^\n。]*", jd)
    busy = first(r"[^\n。]*高并发[^\n。]*", jd) or skill_line
    dims = {
        "skills": {"score": 86, "claims": pick("读写分离", "Kafka"), "quote": skill_line, "reason": "Go、MySQL、Kafka 有对应经历"},
        "internship": {"score": 80 if "高并发" in jd else 74, "claims": pick("压测"), "quote": busy, "reason": "订单服务压测"},
        "projects": {"score": None, "reason": "JD 未写项目要求"},
        "education": {"score": None, "reason": "学历专业在本机核对"},
    }
    if not skill_line:
        dims["skills"] = {"score": None, "reason": "JD 未写技能"}
    return {"dimensions": dims}

def tool_json(m):
    try:
        return json.loads(text_of(m))
    except ValueError:
        return {}

SEARCH = "2027 届 校招 后端"

class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    # 设置 · 模型「测试连接」读模型列表（只记路径，不记请求头）
    def do_GET(self):
        with open(LOG, "a") as f:
            f.write(json.dumps({"path": self.path, "body": None}, ensure_ascii=False) + "\n")
        if self.path != "/v1/models":
            self.send_response(404)
            self.end_headers()
            return
        reply = json.dumps({"object": "list", "data": [
            {"id": "fake-model", "object": "model"}, {"id": "fake-strong", "object": "model"}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(reply)))
        self.end_headers()
        self.wfile.write(reply)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        with open(LOG, "a") as f:
            f.write(json.dumps({"path": self.path, "body": body}, ensure_ascii=False) + "\n")
        if self.path == "/v1/systemone":
            reply = json.dumps(jev.decide(body), ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(reply)))
            self.end_headers()
            self.wfile.write(reply)
            return
        msgs = body.get("messages", [])
        last = msgs[-1] if msgs else {}
        tools = [t["function"]["name"] for t in body.get("tools", [])]
        chunks, call = [], None
        # 上一步调的是哪个工具（看最后一条带 tool_calls 的助手消息）
        called = next((c["function"]["name"] for m in reversed(msgs) if m.get("role") == "assistant"
                       for c in (m.get("tool_calls") or [])), "")
        system = text_of(msgs[0]) if msgs and msgs[0].get("role") == "system" else ""
        user_src = "".join(text_of(m) for m in msgs if m.get("role") == "user")
        plugged = next((r for r in (h(system, msgs, tools) for h in PLUGINS) if r is not None), None)
        if plugged and "tool" in plugged:
            t = plugged["tool"]
            call = {"index": 0, "id": "call_p", "type": "function",
                    "function": {"name": t["name"], "arguments": json.dumps(t["arguments"], ensure_ascii=False)}}
        elif plugged:
            reply = plugged["text"]
            chunks = [reply[i:i + 40] for i in range(0, len(reply), 40)]
        elif "仅重写以下退回的行" in system:
            # 重写一次：原样交回（数字仍没有出处，留给你三选一）
            rep = json_key(msgs, "repair") or []
            out = {"lines": [r["line"] for r in rep if r.get("kind") == "resume_line"], "summary": [], "skills": []}
            reply = json.dumps(out, ensure_ascii=False)
            chunks = [reply[i:i + 40] for i in range(0, len(reply), 40)]
        elif "只执行审稿步骤" in system:
            chunks = ['{"edits": []}']
        elif "执行起草步骤" in system:
            reply = json.dumps(tailor_draft(json_key(msgs, "master_sections")), ensure_ascii=False)
            chunks = [reply[i:i + 40] for i in range(0, len(reply), 40)]
        elif "提取结构化条件" in system:
            reply = json.dumps(parse_jd(jd_of(msgs)), ensure_ascii=False)
            chunks = [reply[i:i + 40] for i in range(0, len(reply), 40)]
        elif "根据用户消息指定的模式评估岗位" in system:
            reply = json.dumps(score_jd(jd_of(msgs), user_src), ensure_ascii=False)
            chunks = [reply[i:i + 40] for i in range(0, len(reply), 40)]
        elif last.get("role") == "tool" and called == "web_search":
            # 第 8 步联网搜岗位：搜完挑出招聘页，交给 jobs.import
            urls = [it["url"] for it in tool_json(last).get("items", []) if "/jobs/" in it.get("url", "")]
            call = {"index": 0, "id": "call_j", "type": "function",
                    "function": {"name": "jobs_import", "arguments": json.dumps({"urls": urls, "query": SEARCH}, ensure_ascii=False)}}
        elif last.get("role") == "tool" and called == "jobs_import":
            got = tool_json(last)
            top = [t for t in got.get("top", []) if t.get("resume_score") is not None or t.get("target_score") is not None]
            chunks = [f"{got.get('added', 0)} 个新岗位已加入「岗位」，来源为招聘官网。", f"得分最高的 {len(top)} 个："]
            call = {"index": 0, "id": "call_s", "type": "function",
                    "function": {"name": "schedule_create", "arguments": json.dumps({"title": "每天搜索新的校招公告", "rule": "daily 09:00", "task_kind": "web.job_search", "params": {"query": SEARCH, "cities": ["北京", "上海"], "limit": 10}}, ensure_ascii=False)}}
        elif "校招公告" in text_of(last) and "web_search" in tools:
            call = {"index": 0, "id": "call_w", "type": "function",
                    "function": {"name": "web_search", "arguments": json.dumps({"query": SEARCH, "limit": 10}, ensure_ascii=False)}}
        elif last.get("role") == "tool":
            chunks = ["已记住，", "以后只约线上面试。"] if "memory" in called else ["已提出定时任务卡片，", "请在卡片上确认。"]
        elif "记住" in text_of(last) and any("memory_commit" in t for t in tools):
            # 第 5 步：你说「记住……」，助手调 memory.commit，原话片段取自你这条消息
            call = {"index": 0, "id": "call_m", "type": "function",
                    "function": {"name": "memory_commit", "arguments": json.dumps({"action": "remember", "quote": "以后只约线上面试", "attr": "pref.interview", "content": "只约线上面试", "send_form": "面试只约线上"}, ensure_ascii=False)}}
        elif text_of(last).endswith("自检：读取做法") and "guide_read" in tools:
            call = {"index": 0, "id": "call_read", "type": "function",
                    "function": {"name": "guide_read", "arguments": json.dumps({"name": "proposals"})}}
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

server = ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H)
if len(sys.argv) == 4:
    pathlib.Path(sys.argv[3]).write_text(str(server.server_port))
server.serve_forever()
