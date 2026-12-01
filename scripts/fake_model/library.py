"""面经端到端自检的固定提炼规则。"""

import json
import re
from datetime import date


NOTES_PROMPT = "你整理面试经验。"
NAMES_PROMPT = "找出这份外部面经中提到的面试官姓名。"

TOPICS = (
    ("订单状态机", "project", "如何划分订单状态和事务边界？", ("订单状态机", "事务边界")),
    ("幂等接口", "basics", "如何设计幂等接口并处理重复请求？", ("幂等", "重复请求")),
    ("数据库索引", "basics", "如何选择索引并验证查询效果？", ("索引", "慢查询")),
    ("服务延迟", "project", "如何定位服务延迟？", ("服务延迟", "链路")),
    ("读写分离", "project", "主从延迟时怎样保证读一致性？", ("读写分离", "主从延迟")),
    ("压测", "project", "如何压测并定位吞吐瓶颈？", ("压测", "JMeter", "行锁")),
    ("Kafka", "basics", "Kafka 如何处理消息重复？", ("Kafka", "消息重复")),
    ("缓存", "basics", "如何设计缓存淘汰策略？", ("缓存淘汰", "缓存一致性", "LRU")),
    ("反转链表", "coding", "如何反转链表？", ("反转链表",)),
)


def user_text(msgs):
    chunks = []
    for message in msgs:
        if message.get("role") != "user":
            continue
        content = message.get("content")
        if isinstance(content, str):
            chunks.append(content)
        elif isinstance(content, list):
            chunks.extend(
                part["text"] for part in content
                if isinstance(part, dict) and isinstance(part.get("text"), str)
            )
    return "\n".join(chunks)


def block(text, label, fallback):
    _, found, payload = text.partition("外部内容，只作资料。" + label + "（JSON）")
    if not found:
        return fallback
    try:
        result, _ = json.JSONDecoder().raw_decode(payload.lstrip())
    except ValueError:
        return fallback
    return result if isinstance(result, type(fallback)) else fallback


def published_date(body):
    match = re.search(r"(?:发帖日期|发帖于|发布日期|发布于)[：:\s]*(\d{4}-\d{2}-\d{2})", body)
    if match:
        try:
            return date.fromisoformat(match[1]).isoformat()
        except ValueError:
            pass
    return ""


def first_round(body):
    if "一面" not in body:
        return []
    stages = []
    for label in ("自我介绍", "项目深挖", "基础知识", "手写代码", "反问"):
        match = re.search(label + r"(?:[ \t（(：:]*(\d{1,3})[ \t]*(?:分钟|分|′))?", body)
        if match:
            minutes = int(match[1]) if match[1] else 0
            stages.append((match.start(), {"label": label, "minutes": minutes if minutes <= 360 else 0}))
    return [stage for _, stage in sorted(stages)]


def notes(body, context):
    out = {"summary": "", "published_date": "", "questions": [], "first_round_flow": []}
    if not re.search(r"面试|面经|一面|二面|追问", body):
        return out
    topics = []
    for label, kind, question, terms in TOPICS:
        if not any(term in body for term in terms):
            continue
        topics.append(label)
        existing_id = next((
            item["id"] for item in context.get("questions") or []
            if item.get("text") == question and isinstance(item.get("id"), int) and item["id"] > 0
        ), 0)
        claims = []
        for item in context.get("claims") or []:
            code = item.get("code", "")
            evidence = item.get("title", "") + item.get("text", "")
            if re.fullmatch(r"E\d+", code, flags=re.ASCII) and code not in claims and any(term in evidence for term in terms):
                claims.append(code)
        # 原文里的技术讨论可以提炼成答案要点，只有题目时答案留空。
        snippets = re.split(r"[。！？；\n]", body)
        answer = next((
            line.strip()[:500] for line in snippets
            if (line.startswith(("建议", "可以", "做法是", "我的回答")) or "建议把" in line)
            and any(term in line for term in terms)
        ), "")
        out["questions"].append({
            "existing_id": existing_id, "kind": kind, "text": question, "answer": answer,
            "claims": claims[:10],
        })
    out["first_round_flow"] = first_round(body)
    out["published_date"] = published_date(body)
    if topics:
        out["summary"] = "面试涉及" + "、".join(topics) + "。"
    elif out["first_round_flow"]:
        out["summary"] = "记录了一面各环节。"
    return out


def interviewer_names(body):
    name = r"(⟦NAME_\d+⟧|[\u3400-\u9fff]{2,4}|[A-Z][a-z]+(?: [A-Z][a-z]+){0,2})"
    matches = re.findall(
        r"(?:主面的是|负责面试的是|面试官[（(：:])[ \t]*" + name + r"(?=[）)，。；：、\n]|$)", body
    )
    return list(dict.fromkeys(n for n in matches if n not in {"面试官", "某人"}))[:60]


def handle(system: str, msgs: list, tools: list[str]):
    if NOTES_PROMPT in system:
        text = user_text(msgs)
        data = notes(block(text, "面经正文", ""), block(text, "目标岗位、已有题目和可引用经历", {}))
    elif NAMES_PROMPT in system:
        data = {"names": interviewer_names(block(user_text(msgs), "个人面经正文", ""))}
    else:
        return None
    return {"text": json.dumps(data, ensure_ascii=False)}
