import json
import re
from datetime import datetime, timedelta


PROMPT = "你只分类这条求职消息。"
HEADING = re.compile(
    r"(?P<company>\S+)\s+(?P<role>[^：:\n]+?)\s+"
    r"(?:(?P<round>[一二三四五]面)邀请|(?P<offer>Offer))[：:]",
    re.IGNORECASE,
)
INTERVIEW_TIME = re.compile(
    r"(?P<month>\d{1,2})\s*月\s*(?P<day>\d{1,2})\s*日\s*"
    r"(?P<hour>\d{1,2})[:：](?P<minute>\d{2})"
)
MESSAGE_TIME = re.compile(r"消息时间与时区：([^\s]+)")


def source_texts(msgs):
    for message in msgs:
        if message.get("role") != "user":
            continue
        content = message.get("content")
        if isinstance(content, list):
            content = "".join(part.get("text", "") for part in content if isinstance(part, dict))
        if not isinstance(content, str):
            continue
        try:
            block = json.loads(content)
        except ValueError:
            continue
        external = block.get("external_message") if isinstance(block, dict) else None
        if isinstance(external, dict):
            for field in ("body", "subject"):
                if isinstance(external.get(field), str):
                    yield external[field]


def interview_times(source, system):
    date = INTERVIEW_TIME.search(source)
    reference = MESSAGE_TIME.search(system)
    if not date or not reference:
        return {}
    try:
        base = datetime.fromisoformat(reference.group(1))
        if base.tzinfo is None:
            return {}
        start = base.replace(
            month=int(date["month"]), day=int(date["day"]),
            hour=int(date["hour"]), minute=int(date["minute"]), second=0, microsecond=0,
        )
    except ValueError:
        return {}
    times = {"starts_at": int(start.timestamp() * 1000)}
    duration = re.search(r"时长\s*(\d{1,2})\s*小时", source)
    if duration and int(duration[1]) > 0:
        end = start + timedelta(hours=int(duration[1]))
        times["ends_at"] = int(end.timestamp() * 1000)
    return times


def handle(system, msgs, tools):
    if PROMPT not in system:
        return None
    for source in source_texts(msgs):
        heading = HEADING.search(source)
        if not heading:
            continue
        quote = source[heading.start():].strip()[:4000]
        out = {
            "kind": "offer" if heading["offer"] else "interview",
            "quote": quote,
            "company": heading["company"][:200],
            "role": heading["role"].strip()[:200],
        }
        if heading["round"]:
            out["round"] = heading["round"]
            out.update(interview_times(quote, system))
            mode = re.search(r"视频面试|现场面试|电话面试", quote)
            if mode:
                out["format"] = mode[0]
            link = re.search(r"链接[^。！？\n]*发送", quote)
            if link:
                out["link_note"] = link[0][:500]
        return {"text": json.dumps(out, ensure_ascii=False)}
    return {"text": '{"kind":"other","quote":""}'}
