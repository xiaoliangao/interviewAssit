"""第 13 步网申夹具的固定决策。"""

import json
import os
import re


def matches_key(label, criteria):
    for captions, keys in (
        (("姓名", "全名", "name"), ("profile.name（",)),
        (("手机", "电话", "phone"), ("profile.phone（",)),
        (("邮箱", "邮件", "email"), ("profile.email（",)),
        (("学校", "院校"), (".school（",)),
        (("学历", "学位"), (".degree（",)),
        (("专业",), (".major（",)),
        (("期望薪资", "期望待遇"), ("decision.salary（",)),
        (("调剂",), ("decision.accept_adjust（",)),
    ):
        if any(caption in label.lower() for caption in captions):
            for option, description in criteria.items():
                if any(key in description for key in keys):
                    return option
    return "none"


def decide(body):
    state = body.get("state")
    if not isinstance(state, dict):
        state = {}
    controls = {c["id"]: c for c in state.get("controls", [])}
    choices = state.get("candidates", [])
    state_text = json.dumps(body.get("state"), ensure_ascii=False)
    all_low = "JEV_LOW" in state_text or os.getenv("FAKE_JEV_LOW") == "all"
    submit_low = all_low or "JEV_SUBMIT_LOW" in state_text or os.getenv("FAKE_JEV_LOW") == "submit"
    answers = {}
    for name, question in body.get("questions", {}).items():
        criteria = question.get("criteria", {})
        low = all_low or "JEV_LOW" in question.get("instructions", "")
        if question["type"] == "noul":
            answers[name] = {"type": "noul", "noul": 0.5 if submit_low or low else 0.98}
            continue
        if name == "page_state":
            choice = "job_detail"
            if any(c["role"] in ("form", "file") for c in controls.values()):
                choice = "form"
            elif sum(state.get("title", "") in c.get("label", "") for c in controls.values()
                     if c["role"] == "link") > 1:
                choice = "job_list"
        elif name == "step":
            best = next((c for role in ("read_back", "upload", "fill", "next_page", "done", "click", "need_user", "wait")
                         for c in choices if c["role"] == role), {})
            choice = best.get("id")
        else:
            choice = matches_key(controls.get(name, {}).get("label", ""), criteria)
        if choice not in criteria:
            choice = next(iter(criteria))
        p = 0.5 if low else 0.92
        probabilities = {option: p if option == choice else (1 - p) / max(1, len(criteria) - 1)
                         for option in criteria}
        answers[name] = {"type": "choice", "choice": choice, "confidence": p, "probabilities": probabilities}
    return {"model": body["model"], "answers": answers, "usage": {"input_tokens": 200, "output_tokens": 20}}


def handle(system, msgs, tools):
    if "根据本机字段状态、站点经验" not in system:
        if "你为当前岗位找网申入口" not in system:
            return None
        text = next((m.get("content", "") for m in msgs if m.get("role") == "user"), "")
        if not isinstance(text, str):
            text = "".join(part.get("text", "") for part in text)
        fields = re.search(r"本机流程：(\{[^\n]*\})", text)
        saved = {f["element"]: f for f in json.loads(fields[1]).get("fields", [])} if fields else {}
        keys = re.search(r"可用值键：(\[[^\n]*\])", text)
        criteria = {key: key + "（" for key in json.loads(keys[1])} if keys else {}
        op = {"tool": "need_user", "element": "", "key": "", "reason": "manual_action"}
        for match in re.finditer(r'- (?:textbox|combobox) ("[^"\n]*") \[ref=(e\d+)\]', text):
            label, element = json.loads(match[1]), match[2]
            field = saved.get(element, {})
            key = matches_key(label, criteria)
            if field.get("state") in ("filled", "yours") or key == "none":
                continue
            op = {"tool": "read_back" if field.get("key") == key else "fill",
                  "element": element, "key": key, "reason": ""}
            break
        else:
            next_button = re.search(r'- button "(?:下一步|Next)" \[ref=(e\d+)\]', text)
            if next_button:
                op = {"tool": "next_page", "element": next_button[1], "key": "", "reason": ""}
        return {"text": json.dumps(op, ensure_ascii=False)}
    user = next((m.get("content", "") for m in msgs if m.get("role") == "user"), "")
    if not isinstance(user, str):
        user = "".join(part.get("text", "") for part in user)
    fields = json.loads(user).get("fields", [])
    problems = [f"必填项「{f['label']}」尚未读回。" for f in fields if f["required"] and f["state"] != "verified"]
    return {"text": json.dumps({"can_submit": not problems, "problems": problems}, ensure_ascii=False)}
