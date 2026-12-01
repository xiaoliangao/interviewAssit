"""能力评级和方向推荐自检的结构化回复。"""

import json
import pathlib
import re


CATALOG_PATH = pathlib.Path(__file__).resolve().parents[2] / "internal/memory/ability/catalog-v1.json"
GRADES = "ABCDE"
FIXTURE_SKILLS = ("go", "sql", "http")
GO_ANSWER = "我用 Go 的 context 取消任务，利用有缓冲的通道限制并发，收集第一个错误，并用测试确认取消后全部工作协程退出。"
SQL_CLAIM = "我用 SQL 编写连接、聚合和子查询，并校验查询结果。"
SQL_C = "独立编写 SQL 连接、聚合和子查询，并核对查询结果。"


def _payload(messages):
    for message in reversed(messages):
        if message.get("role") != "user":
            continue
        content = message.get("content")
        if isinstance(content, list):
            content = "".join(part.get("text", "") for part in content if isinstance(part, dict))
        try:
            value = json.loads(content)
        except (TypeError, ValueError):
            continue
        if isinstance(value, dict):
            return value
    return {}


def _draft(data):
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["skills"]
    items = []
    for skill in catalog:
        if skill["key"] not in FIXTURE_SKILLS:
            continue
        terms = {term.casefold() for term in [skill["name"], *skill["aliases"]]}
        refs, questions = [], []
        for source in data.get("sources") or []:
            ref = source.get("ref", "")
            if not re.fullmatch(r"[JQP][1-9][0-9]*", ref):
                continue
            listed = {term.casefold() for term in source.get("skills") or []}
            summary = source.get("question_summary", "")
            if not terms.intersection(listed) and not any(
                re.search(r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])", summary.casefold())
                for term in terms
            ):
                continue
            if len(refs) < 8 and ref not in refs:
                refs.append(ref)
            question = source.get("question_id")
            if ref.startswith("Q") and isinstance(question, int) and question > 0 and question not in questions:
                questions.append(question)
        if refs:
            criteria = {**skill["criteria"]}
            if skill["key"] == "sql":
                criteria["C"] = SQL_C
            items.append({
                "name": skill["name"], "aliases": [], "refs": refs, "criteria": criteria,
                "practice_question_ids": questions[:3], "project_task": skill["project_task"],
                "doc_key": skill["doc_key"] if skill["doc_key"] in (data.get("doc_keys") or []) else None,
            })
    return {"items": items}


def _assess(data):
    checks = {grade: {"grade": grade, "state": "unknown", "refs": []} for grade in GRADES}
    # 摘录来自实际答句或声明，避免把题面、弱回答或脱敏占位符评成高档。
    for kind, quote, current, next_grade in [
        ("mock_correct", GO_ANSWER, "B", "A"),
        ("claim", SQL_CLAIM, "C", "B"),
    ]:
        evidence = next((item for item in (data.get("evidence") or [])
                         if item.get("kind") == kind and quote in item.get("evidence", "")), None)
        if evidence is not None and re.fullmatch(r"V[1-9][0-9]*", evidence.get("id", "")):
            ref = {"id": evidence["id"], "quote": quote}
            checks[current].update(state="pass", refs=[ref])
            checks[next_grade].update(state="partial", refs=[ref])
            break
    return {"checks": list(checks.values())}


def _candidates(data):
    selected = []
    for group in (data.get("groups") or [])[:12]:
        group_id = group.get("cluster_id", "")
        if not re.fullmatch(r"G[1-9][0-9]*", group_id):
            continue
        titles = [label.get("ref", "") for label in group.get("titles") or []]
        presets = [label.get("ref", "") for label in group.get("presets") or []]
        choice = next((ref for ref in titles if re.fullmatch(r"T[1-9][0-9]*", ref)), None)
        if choice is None:
            choice = next((ref for ref in presets if re.fullmatch(r"P[1-9][0-9]*", ref)), None)
        if choice is not None:
            selected.append({"cluster_id": group_id, "name_ref": choice})
    return {"candidates": selected}


def handle(system, msgs, tools):
    if "你为求职方向起草可由用户修改的能力项和五档标准" in system:
        response = _draft(_payload(msgs))
    elif "你按用户已确认的 A 至 E 五档逐项核对可观察表现" in system:
        response = _assess(_payload(msgs))
    elif "你只负责为可能相关的岗位分组选用已提供的名称" in system:
        response = _candidates(_payload(msgs))
    else:
        return None
    return {"text": json.dumps(response, ensure_ascii=False)}
