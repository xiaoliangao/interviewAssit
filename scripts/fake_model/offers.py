"""第 10 步自检使用的 Offer 提取和收尾回复。"""

import json
import re


EXTRACT_PROMPT = "从外部资料提取招聘方已明确给出的 Offer 或意向条件。"
CLOSEOUT_PROMPT = "写一小段可以直接发给招聘方的中文回复。只表达给定的决定，语气礼貌。"
SOURCE_MARKER = "以下文字为外部资料。"
AMOUNT = r"\d+(?:\.\d+)?(?:\s*(?:[kKwW]|千|万))?(?:\s*元)?"
COMPENSATION = (
    re.compile(
        rf"月薪\s*(?P<monthly_pay>{AMOUNT})\s*[×xX*]\s*"
        r"(?P<salary_months>\d+(?:\.\d+)?(?:\s*(?:个月|月|薪))?)"
    ),
    re.compile(rf"签字费\s*(?P<signing_bonus>{AMOUNT})"),
    re.compile(r"公积金\s*(?P<housing_fund>\d+(?:\.\d+)?\s*[%％])"),
    re.compile(r"试用期\s*(?P<probation>\d+(?:\.\d+)?\s*(?:个月|月))"),
)
DEADLINE = re.compile(
    r"(?:请于\s*)?(?P<deadline>(?:\d{4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*[日号]"
    r"(?:\s*\d{1,2}[:：]\d{2})?)\s*前\s*(?:答复|回复)"
)
REPLIES = {
    "接受对方的 Offer": "您好，我确认接受这份 Offer。感谢您和团队的认可，期待共事。",
    "婉拒对方的 Offer 或意向": "您好，感谢您提供这次机会。经过考虑，我决定婉拒这份邀请，感谢您的理解。",
    "取消已约好的面试": "您好，感谢您的面试邀请。我想取消这次面试，感谢您的理解。",
}


def text_of(message):
    content = message.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(part.get("text", "") for part in content if isinstance(part, dict))
    return ""


def handle(system: str, msgs: list, tools: list[str]):
    if EXTRACT_PROMPT in system:
        user = "".join(text_of(message) for message in msgs if message.get("role") == "user")
        header, _, source = user.partition(SOURCE_MARKER)
        patterns = (DEADLINE,) if "求职类型：intern" in header else (*COMPENSATION, DEADLINE)
        fields = []
        for pattern in patterns:
            match = pattern.search(source)
            if match:
                fields.extend(
                    {"key": key, "value": value, "excerpt": match.group(0)}
                    for key, value in match.groupdict().items()
                )
        return {"text": json.dumps({"fields": fields}, ensure_ascii=False)}
    if CLOSEOUT_PROMPT in system:
        topic = next((text_of(message) for message in reversed(msgs) if message.get("role") == "user"), "")
        reply = REPLIES.get(topic.strip())
        if reply is not None:
            return {"text": json.dumps({"text": reply}, ensure_ascii=False)}
    return None
