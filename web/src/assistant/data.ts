// 助手面板的数据：后端（internal/agent）的记录转成面板要画的条目。
// 记录只追加，界面上始终显示全部；文字已由后端还原。见 docs/step4/A-results.md。
import type { AgentItem, ConversationView } from "@/mygo";

export type SendMode = "send" | "append" | "interrupt"; // 发送、追加（回车）、插话（⌘回车）

export type ExternalBlock = { text: string; source: string; proposal_id?: number };

export type ItemView =
  | { key: string; kind: "user"; text: string }
  | { key: string; kind: "external"; text: string; source: string }
  // memories：这次回答用到的记忆版本编号（「关于你」快照 + 这一轮记忆工具返回的），MEM-27
  | {
      key: string;
      kind: "assistant";
      text: string;
      streaming?: boolean;
      memories?: number[];
      hits?: ImportedJob[]; // 联网搜岗位得分最高的几条（原型 r8-agent-jobs），紧跟在这段回答下面
    }
  | {
      key: string;
      kind: "tool";
      label: string;
      state: "started" | "done" | "error" | "interrupted";
      count?: number; // 搜到几条、读了几个网页这类，行末等宽数字
    }
  | { key: string; kind: "proposal"; proposalId: number }
  | { key: string; kind: "event"; text: string }
  // detail：压缩摘要的正文，点分隔线展开看（12-01 加）
  | { key: string; kind: "divider"; text: string; detail?: string };

type Part = {
  text?: string;
  thinking?: unknown;
  tool_call?: { id: string; name: string; arguments: string };
  tool_result?: { call_id: string; text: string; is_error?: boolean };
};
type Message = {
  role?: string;
  parts?: Part[];
  event?: { text?: string; model_change?: { to?: { model?: string } } };
};
type Details = {
  journal?: boolean;
  stream?: boolean;
  withdrawn?: boolean;
  request_id?: string;
  call_id?: string;
  proposal_id?: number;
  raw?: string;
  source?: string;
  memories_used?: number[];
};

export type ImportedJob = {
  job_id: number;
  company: string;
  title: string;
  city: string;
  source_ref: string;
  resume_score: number | null;
  target_score: number | null;
};

// 工具在面板里的叫法；没列的照原名显示
const toolNames: Record<string, string> = {
  "web.search": "联网搜索",
  "web.fetch": "读网页",
  "jobs.import": "读取招聘官网",
  "jobs.collect": "开始采集岗位",
  "rank.score": "给岗位打分",
  "applications.add": "添加投递",
  "applications.progress": "更新投递进度",
  "resume.tailor": "定制简历",
  "apply.start": "开始网申",
  "outreach.greet": "起草招呼语",
  "jobs.search": "查岗位",
  "jobs.get": "读岗位",
  "apps.list": "查投递",
  "apps.get": "读投递",
  "interviews.list": "查面试安排",
  "offers.list": "查 Offer",
  "profile.claims": "读经历要点",
  "usage.summary": "查用量",
  "tasks.list": "查后台任务",
  "guide.read": "读做法说明",
  "memory.search": "查记忆",
  "memory.read": "读记忆",
  "memory.commit": "改记忆",
  "propose.change": "提修改",
  "propose.application": "提投递记录",
  "propose.progress": "提进度更新",
  "schedule.create": "提定时任务",
};

// 日期、求职方向变了时，后端在你的消息前加一段给模型看的附注（单独一段），界面不显示
const NOTE = "[当前对话附注]";

const textOf = (m: Message) =>
  (m.parts ?? [])
    .filter((p) => !p.text?.startsWith(NOTE))
    .map((p) => p.text ?? "")
    .join("")
    .trim();

export function toItems(view: ConversationView): ItemView[] {
  const out: ItemView[] = [];
  const callNames = new Map<string, string>();
  const callArgs = new Map<string, Record<string, unknown>>();
  let hits: ImportedJob[] | undefined; // 等这一轮的回答出来再放在它后面
  const toolAt = new Map<string, number>(); // call_id → out 里那一步的位置
  const toolSpan = new Map<string, number>(); // 一次调用占了几行（jobs.import 展开成几步）
  // 最终回答到了，同一请求的流式分句就不再显示
  const finished = new Set<string>();
  for (const row of view.items as AgentItem[]) {
    const d = (row.details ?? {}) as Details;
    if (row.kind === "assistant" && !d.stream && d.request_id)
      finished.add(d.request_id);
  }

  for (const row of view.items as AgentItem[]) {
    const m = (row.content ?? {}) as Message;
    const d = (row.details ?? {}) as Details;
    const key = String(row.id);
    switch (row.kind) {
      case "user":
        if (!d.withdrawn && textOf(m))
          out.push({ key, kind: "user", text: textOf(m) });
        break;
      case "external":
        out.push({
          key,
          kind: "external",
          text: d.raw ?? "",
          source: d.source ?? "粘贴",
        });
        // 截图识别出的进度变化：卡片跟在这块外部内容后面（PRG-16）
        if (d.proposal_id)
          out.push({
            key: `proposal:${d.proposal_id}`,
            kind: "proposal",
            proposalId: d.proposal_id,
          });
        break;
      case "assistant": {
        if (d.stream && d.request_id && finished.has(d.request_id)) break;
        for (const p of m.parts ?? [])
          if (p.tool_call) {
            callNames.set(p.tool_call.id, p.tool_call.name);
            callArgs.set(
              p.tool_call.id,
              parseJSON(p.tool_call.arguments) ?? {},
            );
          }
        const text = textOf(m);
        if (text) {
          const last = out[out.length - 1];
          // 同一请求的流式分句拼成一段
          if (d.stream && last?.kind === "assistant" && last.streaming)
            last.text += text;
          else {
            out.push({
              key,
              kind: "assistant",
              text,
              streaming: d.stream,
              memories: d.stream
                ? undefined
                : d.memories_used?.length
                  ? d.memories_used
                  : undefined,
              hits: d.stream ? undefined : hits,
            });
            if (!d.stream) hits = undefined;
          }
        }
        break;
      }
      case "tool": {
        const callId = d.call_id ?? key;
        const name = callNames.get(callId) ?? "工具";
        const state = d.journal
          ? "started"
          : ((row.tool_state as "done" | "error" | "interrupted") ?? "done");
        const at = toolAt.get(callId);
        const result = resultOf(m);
        const steps = toolSteps(name, callArgs.get(callId) ?? {}, result);
        const view: ItemView[] = steps.map((st, i) => ({
          key: `tool:${callId}:${i}`,
          kind: "tool",
          label: st.label,
          count: st.count,
          state,
        }));
        if (at === undefined) {
          toolAt.set(callId, out.length);
          out.push(...view);
        } else out.splice(at, toolSpan.get(callId) ?? 1, ...view);
        toolSpan.set(callId, view.length);
        if (name === "jobs.import" && state === "done") {
          // 被硬门槛排除或还没打出分的不算「得分最高」
          const top = (
            result as { top?: ImportedJob[] } | undefined
          )?.top?.filter(
            (j) => j.resume_score != null || j.target_score != null,
          );
          if (top?.length) hits = top.slice(0, 3);
        }
        if (d.proposal_id)
          out.push({
            key: `proposal:${d.proposal_id}`,
            kind: "proposal",
            proposalId: d.proposal_id,
          });
        break;
      }
      case "memory_update":
      case "event": {
        const text = m.event?.text ?? textOf(m);
        if (text) out.push({ key, kind: "event", text });
        break;
      }
      case "model_change":
        out.push({
          key,
          kind: "divider",
          text: `已换用 ${m.event?.model_change?.to?.model ?? "其他模型"}`,
        });
        break;
      case "compaction": {
        // 摘要正文已由后端还原占位符；末尾记录编号块的标签去掉，只留内容
        const summary = dropEmptySections(
          String((row.content as { summary?: unknown } | null)?.summary ?? "")
            .split("\n")
            .filter((line) => !/^\s*<\/?records>\s*$/.test(line)),
        );
        out.push({ key, kind: "divider", text: "以上对话已整理", detail: summary || undefined });
        break;
      }
    }
  }
  return out;
}

// 摘要里没写内容的小标题不显示：一个标题下面（到同级或更高一级的下一个标题为止）没有正文就去掉，
// 子标题都空时上一级也去掉
function dropEmptySections(lines: string[]): string {
  const level = (line: string) => /^(#{1,6})\s/.exec(line)?.[1]?.length ?? 0;
  return lines
    .filter((line, i) => {
      const own = level(line);
      if (!own) return true;
      for (const next of lines.slice(i + 1)) {
        const lv = level(next);
        if (lv && lv <= own) return false;
        if (!lv && next.trim()) return true;
      }
      return false;
    })
    .join("\n")
    .trim();
}

function parseJSON(
  text: string | undefined,
): Record<string, unknown> | undefined {
  if (!text) return undefined;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : undefined;
  } catch {
    return undefined; // 超长结果会被截断，不是完整 JSON
  }
}

function resultOf(m: Message) {
  const part = (m.parts ?? []).find((p) => p.tool_result);
  return part?.tool_result?.is_error
    ? undefined
    : parseJSON(part?.tool_result?.text);
}

// 一次工具调用在面板里是几行：搜索带搜索词和条数；jobs.import 按返回的步骤展开（搜索那步已经单独有了）
function toolSteps(
  name: string,
  args: Record<string, unknown>,
  result: Record<string, unknown> | undefined,
): { label: string; count?: number }[] {
  if (name === "web.search") {
    const items = (result?.items as unknown[] | undefined)?.length;
    const q =
      typeof args.query === "string" ? `搜索「${args.query}」` : "联网搜索";
    return [{ label: q, count: items }];
  }
  if (name === "web.fetch") {
    const title =
      typeof result?.title === "string" && result.title ? result.title : "";
    return [{ label: title ? `读取「${title}」` : "读网页" }];
  }
  if (name === "jobs.import") {
    const steps = (
      result?.steps as { label: string; count: number }[] | undefined
    )?.filter((s) => s.label !== "搜索");
    if (steps?.length)
      return steps.map((s) => ({ label: s.label, count: s.count }));
    const urls = (args.urls as unknown[] | undefined)?.length;
    return [{ label: "读取招聘官网", count: urls }];
  }
  return [{ label: toolNames[name] ?? "调用工具" }];
}
