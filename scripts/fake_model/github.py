"""GitHub 项目要点自检的固定回复。"""

import json


def _payload(messages):
    for message in reversed(messages):
        if message.get("role") != "user":
            continue
        content = message.get("content")
        if isinstance(content, list):
            content = "".join(
                part.get("text", "") for part in content if isinstance(part, dict)
            )
        try:
            value = json.loads(content)
        except (TypeError, ValueError):
            continue
        if isinstance(value, dict) and "external_repository" in value:
            return value
    return {}


def _source(kind, target):
    return {"kind": kind, "target": target, "line_start": 0, "line_end": 0}


def handle(system, msgs, tools):
    pick = "你为 GitHub 项目挑选证据文件。" in system
    extract = "你从 GitHub 项目提取可核验的经历要点。" in system
    if not pick and not extract:
        return None

    data = _payload(msgs)
    repo = data.get("external_repository", {})
    files = {item["path"]: item["id"] for item in repo.get("files", [])}
    if pick:
        wanted = ["main.go", "cache/item.go", "search/handler.go", "config/config.go"]
        experience = next(
            (item["id"] for item in data.get("experiences", [])
             if "校园二手交易平台" in item["title"]), 0
        )
        result = {
            "files": [files[name] for name in wanted if name in files][:data.get("max_files", 200)],
            "experience_id": experience,
        }
    else:
        points = []
        if "功能" in repo.get("sections", []) and "cache/item.go" in files:
            points.append({
                "text": "使用 Go 和 Gin 开发商品搜索与下单服务",
                "sources": [_source("readme", "功能")],
            })
        if "cache/item.go" in files and any(
            commit["hash"] == "a3f9c1e" for commit in repo.get("commits", [])
        ):
            points.append({
                "text": "为商品详情接入 Redis 缓存，p99 由 120ms 降至 15ms",
                "sources": [
                    _source("commit", "a3f9c1e"),
                    _source("file", files["cache/item.go"]),
                ],
            })
        matches = [{"code": item["code"], "sources": []} for item in data.get("existing_claims", [])]
        result = {"claims": points, "matches": matches}
    return {"text": json.dumps(result, ensure_ascii=False)}
