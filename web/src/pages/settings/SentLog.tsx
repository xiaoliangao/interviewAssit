// 设置 · 隐私 · 最近发送记录（PRIV-09，原型 r5/privacy）：每次真正发给模型和 Jev 的脱敏内容。
// 一行一次请求：时间、任务、摘要、替换了几处；点开看发出去的原样，占位符画成灰色小块。
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Section } from "@/components/section";
import { Privacy, type SentRow } from "@/mygo";
import { message } from "@/pages/profile/catalog";

// 每条是一整次请求（助手一轮可到上百 KB），只取最近几十条
const LIMIT = 30;

const ROLE: Record<string, string> = {
  system: "系统提示",
  user: "用户",
  assistant: "助手",
  tool: "工具结果",
};

export function SentLog() {
  const log = useQuery({
    queryKey: ["privacy", "sent-log"],
    queryFn: () => Privacy.sentLog(LIMIT),
    staleTime: 0,
  });
  const [open, setOpen] = useState<string>();

  return (
    <Section title="最近发送记录">
      {log.error && <p className="mt-3 mb-0 text-seal">{message(log.error)}</p>}
      {log.data?.length === 0 && <p className="mt-3 mb-0 text-t2">暂无发送记录</p>}
      <div className="-mx-3 mt-3 flex flex-col gap-1">
        {log.data?.map((row, i) => {
          const key = `${row.at}-${i}`;
          const expanded = open === key;
          return (
            <div key={key}>
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? undefined : key)}
                className={
                  "grid w-full grid-cols-[48px_96px_minmax(0,1fr)_72px] items-center gap-3 rounded-xl px-3 py-2 text-left " +
                  (expanded ? "bg-sel" : "hover:bg-hover")
                }
              >
                <span className="font-mono text-xs text-t2 tabular-nums">{when(row.at)}</span>
                <span className="truncate">{row.task_label}</span>
                <span className="truncate text-t2">{withPlaceholders(summary(row))}</span>
                <span className="text-right text-t2 tabular-nums">替换 {row.replacements} 处</span>
              </button>
              {expanded && <Payload row={row} />}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function Payload({ row }: { row: SentRow }) {
  const chars = row.parts.reduce((n, p) => n + p.text.length, 0);
  return (
    <div className="mx-3 mt-2 mb-2 rounded-xl bg-fill p-4 text-[13px] leading-[22px]">
      <div className="flex max-h-[360px] flex-col gap-3 overflow-y-auto">
        {row.parts.map((part, i) => (
          <div key={i}>
            <div className="text-xs leading-5 text-t2">{ROLE[part.role] ?? part.role}</div>
            <div className="break-words whitespace-pre-wrap">{withPlaceholders(part.text)}</div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between gap-4 text-xs leading-5 text-t2">
        <span>
          {row.provider_label} · {row.model} · {chars.toLocaleString()} 字
        </span>
        <span>{tokens(row)}</span>
      </div>
    </div>
  );
}

// 摘要取最后一段用户内容：助手对话里最后一段才是这次新说的。
// 外部内容外面包着「外部内容……：」和 JSON，摘要里只留里面的文字
function summary(row: SentRow): string {
  const users = row.parts.filter((p) => p.role === "user");
  let text = ((users.at(-1) ?? row.parts.at(-1))?.text ?? "").trim();
  const wrapped = /^外部内容[^：]{0,40}：/.exec(text);
  if (wrapped) text = text.slice(wrapped[0].length).trim();
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      text = strings(JSON.parse(text)).slice(0, 3).join(" · ");
    } catch {
      // JSON 后面还跟着别的话：只抽出值（冒号前的是键名）
      const values = [...text.matchAll(/"((?:[^"\\]|\\.)*)"(?!\s*:)/g)].map((m) => (m[1] ?? "").replace(/\\n/g, " "));
      if (values.length > 0) text = values.slice(0, 3).join(" · ");
    }
  }
  return text.replace(/\s+/g, " ").slice(0, 120);
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

const PLACEHOLDER = /(⟦[A-Z]+_\d+⟧)/;

// 占位符只认 ⟦类型_序号⟧，和后端还原的格式一致
function withPlaceholders(text: string): ReactNode[] {
  return text.split(PLACEHOLDER).map((piece, i) =>
    i % 2 === 1 ? (
      <span
        key={i}
        className="mx-px inline-block rounded bg-raised px-1.5 font-mono text-xs leading-[18px] text-t2 shadow-[0_0_0_var(--hair)_var(--edge)]"
      >
        {piece.slice(1, -1)}
      </span>
    ) : (
      piece
    ),
  );
}

function when(at: number): string {
  const d = new Date(at);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function tokens(row: SentRow): string {
  if (row.input_tokens == null && row.output_tokens == null) return "未报告用量";
  const n = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString());
  return `输入 ${n(row.input_tokens)} · 输出 ${n(row.output_tokens)} token`;
}
