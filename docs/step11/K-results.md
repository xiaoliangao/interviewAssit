# 第 11 步 K　面经与题库

## 接线与界面方法

| 方法 | 参数与结果 |
| --- | --- |
| `library.New(deps)` | 构造服务并在 `Queue` 注册 `library.collect` 和 `library.daily`。自检传 `TestMode: true` 和假 `Web`、假 `Caller`。 |
| `StartDaily(ctx)` | 宿主启动时调用。为活跃求职方向登记本地时间每天 08:00 的规则，发现新方向时补登记。关闭时调用返回的解除订阅函数。每日任务只为还没有安排过首次采集的正式投递入队。 |
| `Refresh(ctx, applicationID)` | 用户刷新和 P 确认面试邀请时调用。返回任务编号。草稿、只打过招呼、未投即结束和已停止采集的方向返回 0。 |
| `ListApplications(ctx, targetID)` | 列出正式投递，传 0 查全部方向。有将来真实面试的投递最先，按面试时间升序。其他投递按投递时间降序。 |
| `Brief(ctx, applicationID)` | 返回归纳并以 `json_set` 写回 `application_briefs.content.library`。每次读取会纳入后来保存的速记与答弱状态。 |
| `Questions(ctx, applicationID, limit)` | 供 I 备面和模拟使用。按提及次数降序。传 0 返回该投递全部题目。 |
| `Question(ctx, id)` | 读取全局题目详情。从投递归纳进入时可直接用该归纳里的题目对象，它已按投递过滤个人出处和简历经历。 |
| `QuestionGroups(ctx)`、`ListQuestions(ctx, filter)` | 全局分组计数和分页。筛选参数为 `kind`、`search`、`limit`、`offset`。 |
| `AddQuestion(ctx, input)`、`UpdateQuestion(ctx, id, input)`、`DeleteQuestion(ctx, id)` | 手动增删改。输入为 `kind`、`text`、`answer`、`sources` 和可选的 `claims`。新增时可选 `application_id` 归到对应公司和岗位。代码题在 `sources` 传题目链接，在 `answer` 保存自己的解法。 |
| `ImportPersonal(ctx, applicationID, text)`、`PersonalNotes(ctx, applicationID)` | 导入手写或粘贴的文字，返回面经编号。导入完成后可读经过姓名清理的正文。归纳里提供摘要和编号。 |
| `AddAnswer(ctx, input)` | 供「加入题库」按钮直接使用。传 `conversation_id`、`turn_task_id`、`citation_ids`、`kind`、`text` 和 `answer`。后端只接受属于该对话该轮任务的网页引用。将同一服务传入 `agent.Deps.Library` 可启用助手工具。 |
| `MarkWeak(ctx, questionIDs)` | I 复盘时标志题目答弱。 |
| `Label()`、`Pending(ctx, targetID)`、`Stop(ctx, targetID)` | 把服务注册为 O 的「面经采集」停止项。停止指定方向的采集任务和每日排程，保留已入库的内容。 |

可以使用现有数据变更订阅刷新界面。相关表名为 `tasks`、`schedules`、`mianjing`、`questions`、`application_briefs` 和 `interviews`。

## 投递列表 JSON

```json
[
  {
    "application_id": 1,
    "target_id": 1,
    "company": "样例公司",
    "role": "后端开发",
    "status": "interviewing",
    "applied_at": 1795824000000,
    "next_interview_at": 1796025600000,
    "recent_note_count": 2,
    "collecting": false
  },
  {
    "application_id": 6,
    "target_id": 1,
    "company": "样例公司",
    "role": "服务端开发",
    "status": "applied",
    "applied_at": 1795910400000,
    "recent_note_count": 0,
    "collecting": true
  }
]
```

时间统一为 Unix 毫秒。近三个月篇数按公开出处的发布日期计算，可核对的日期缺失时用采集日期。`collecting` 涵盖排队和运行。

## 归纳 JSON

```json
{
  "application_id": 1,
  "company": "样例公司",
  "role": "后端开发",
  "recent_note_count": 2,
  "first_round_flow": [
    {"label": "自我介绍", "minutes": 5},
    {"label": "项目深挖", "minutes": 20},
    {"label": "反问"}
  ],
  "first_round_flow_public": true,
  "flow_model": "样例模型",
  "flow_prompt_version": "library.notes.v1",
  "question_count": 1,
  "question_groups": [
    {"kind": "project", "label": "项目追问", "count": 0},
    {"kind": "basics", "label": "基础知识", "count": 1},
    {"kind": "coding", "label": "手写代码", "count": 0},
    {"kind": "hr", "label": "HR", "count": 0}
  ],
  "questions": [
    {
      "id": 1,
      "kind": "basics",
      "origin": "mianjing",
      "text": "如何设计缓存淘汰策略？",
      "answer": "说明 LRU 的适用场景。",
      "mentions": 2,
      "claims": ["E05"],
      "weak": true,
      "company_id": 1,
      "role": "后端开发",
      "last_seen_at": 1796022000000,
      "mentioned_notes": 2,
      "latest_source_at": 1796022000000,
      "weak_reason": "模拟面试中，这道题的回答被标记为含糊。",
      "weak_at": 1796022000000,
      "source_details": [
        {
          "origin": "public",
          "url": "https://example.org/interview/1",
          "site": "example.org",
          "title": "样例公司 · 后端开发面经",
          "summary": "一面追问缓存淘汰。",
          "note_id": 1,
          "at": 1796022000000
        },
        {
          "origin": "public",
          "url": "https://example.org/interview/2",
          "site": "example.org",
          "title": "样例公司 · 后端开发面经",
          "summary": "要求比较缓存淘汰策略。",
          "note_id": 2,
          "at": 1795935600000
        }
      ],
      "claim_details": [
        {
          "id": 5,
          "code": "E05",
          "title": "缓存策略",
          "experience_id": 1,
          "experience_title": "缓存改造",
          "experience_org": "样例团队",
          "experience_kind": "project",
          "resume_uses": 2
        }
      ],
      "sources": [
        "https://example.org/interview/1",
        "https://example.org/interview/2"
      ]
    }
  ],
  "personal_notes": [
    {"id": 3, "summary": "记录了项目追问和下一轮安排。", "created_at": 1796022000000}
  ],
  "recaps": [
    {
      "interview_id": 1,
      "round": "一面",
      "scheduled_at": 1796025600000,
      "recap": {"asked": ["缓存"], "weak": [], "revealed": "下一轮聊项目"}
    }
  ]
}
```

题目详情复用 `questions` 中的对象格式。`question_count` 用于「全部 N 道题」。出处正文独立于聚合对象。公开面经的展示标题根据公司和岗位生成，现有表只保留链接、站点、一句摘要和日期元数据。公开来源的页面全文只走现有网页读取层的短期缓存。答疑出处通过原引用编号回读页面标题、简短摘录和日期。答弱的说明由现有的标志生成，当前复盘接口只传题目编号。

## 助手工具 `library.add_question`

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["text", "answer", "kind", "citation_ids"],
  "properties": {
    "text": {"type": "string", "minLength": 1},
    "answer": {"type": "string", "minLength": 1},
    "kind": {"type": "string", "enum": ["project", "basics", "coding", "hr"]},
    "citation_ids": {
      "type": "array",
      "minItems": 1,
      "maxItems": 20,
      "uniqueItems": true,
      "items": {"type": "integer", "minimum": 1}
    }
  }
}
```

工具成功时返回 `{"id":1,"origin":"qa"}`，界面显示来源「答疑」。对话和任务编号由助手运行时提供，重跑同一工具调用复用已入库的题目。

## 验收

- `go test ./internal/library/... ./internal/agent/... && go vet ./internal/library/...`
- 本地假网页和假模型覆盖正式投递门槛、邀请再刷新、公开正文入库隔离、同义去重、经历编号有效性、个人面经姓名清理、近三月计数、弱项与速记、方向级停止、答疑来源和跨轮引用拦截。
- 宿主接线、真实网站与截图对照由主持人验收。录音导入个人面经留作后续。
