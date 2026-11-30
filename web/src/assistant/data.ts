// 助手面板的数据：后端（internal/agent）的记录转成面板要画的条目。
// 记录只追加，界面上始终显示全部；文字已由后端还原。见 docs/step4/A-results.md。
import type { AgentItem, ConversationView } from "@/mygo";

export type SendMode = "send" | "append" | "interrupt"; // 发送、追加（回车）、插话（⌘回车）

export type ExternalBlock = { text: string; source: string };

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
    }
  | {
      key: string;
      kind: "tool";
      label: string;
      state: "started" | "done" | "error" | "interrupted";
    }
  | { key: string; kind: "proposal"; proposalId: number }
  | { key: string; kind: "event"; text: string }
  | { key: string; kind: "divider"; text: string };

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

// 工具在面板里的叫法；没列的照原名显示
const toolNames: Record<string, string> = {
  "jobs.search": "查岗位",
  "jobs.get": "读岗位",
  "apps.list": "查投递",
  "apps.get": "读投递",
  "interviews.list": "查面试安排",
  "offers.list": "查 Offer",
  "profile.claims": "读经历要点",
  "usage.summary": "查花费",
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
  const toolAt = new Map<string, number>(); // call_id → out 里那一步的位置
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
        break;
      case "assistant": {
        if (d.stream && d.request_id && finished.has(d.request_id)) break;
        for (const p of m.parts ?? [])
          if (p.tool_call) callNames.set(p.tool_call.id, p.tool_call.name);
        const text = textOf(m);
        if (text) {
          const last = out[out.length - 1];
          // 同一请求的流式分句拼成一段
          if (d.stream && last?.kind === "assistant" && last.streaming)
            last.text += text;
          else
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
            });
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
        const step: ItemView = {
          key: `tool:${callId}`,
          kind: "tool",
          label: toolNames[name] ?? "调用工具",
          state,
        };
        if (at === undefined) {
          toolAt.set(callId, out.length);
          out.push(step);
        } else out[at] = step;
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
      case "compaction":
        out.push({ key, kind: "divider", text: "以上对话已整理" });
        break;
    }
  }
  return out;
}
