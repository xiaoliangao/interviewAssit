"""自检使用的对话标题、推荐问题和压缩摘要。"""

import json


def handle(system, msgs, tools):
    # 上下文压缩（AGT-17、34）：按摘要的输出结构回一份固定内容
    if system.startswith("你为求职助手整理对话"):
        summary = {key: "" for key in ("goal", "requirements", "completed", "in_progress",
                                       "blocked", "decisions", "next_steps", "continuation")}
        summary["goal"] = "自检：整理对话的摘要"
        summary["next_steps"] = "接着处理较新的消息"
        return {"text": json.dumps(summary, ensure_ascii=False)}
    if "为这段对话拟一个中文短标题" in system:
        return {"text": json.dumps({"title": "求职对话"}, ensure_ascii=False)}
    if "为本机求职助手 Xy 的空对话拟" not in system:
        return None

    content = msgs[-1]["content"]
    if isinstance(content, list):
        content = "".join(part.get("text", "") for part in content if isinstance(part, dict))
    request = json.loads(content)
    state = request["state"]
    available = {capability["id"] for capability in request["capabilities"]}
    questions = []
    if not state["claims"]:
        questions.append((1, "帮我整理贴出的简历经历"))
    if not state["has_target"]:
        questions.append((2, "帮我梳理求职方向"))
    elif not state["jobs"]:
        questions.append((11, "帮我收集一批符合方向的岗位"))
    if state["new_jobs_last_3_days"]:
        questions.append((4, "帮我按技术栈查找岗位"))
    if state["interviews_next_7_days"]:
        questions.append((7, "列出未来一周的面试安排"))
    if state["unanswered_over_7_days"]:
        questions.append((6, "列出超过一周的已投递岗位"))
    if state["claims"]:
        questions.append((3, "查看已确认的经历要点"))
    if not state["new_jobs_last_3_days"]:
        questions.append((4, "帮我按城市查找岗位"))
    questions.extend(((8, "查看本月模型用量"), (9, "列出后台运行的任务")))
    result = [{"text": text, "capability": capability}
              for capability, text in questions if capability in available]
    return {"text": json.dumps({"questions": result[:5]}, ensure_ascii=False)}
