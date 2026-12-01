// 接受 Offer 后的收尾（PRG-21，原型 r7/offer-accept）：Offer 对比页的弹出表单和「待处理」里的卡片共用。
// 第 0 条是「确认接受」本身（就是主要按钮），其余逐条勾选：停掉的后台活动、邮件草稿（只给复制）、BOSS 消息（确认后发送，文案可改）。
import { useQuery } from "@tanstack/react-query";
import { Archive, Check } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  Agenda,
  type CloseoutItemResult,
  type Item,
  type ItemEdit,
  Offers,
  type Proposal,
} from "@/mygo";
import { jobTypeLabel, message } from "@/pages/profile/catalog";
import { useTargets } from "@/pages/profile/Target";
import { mdhm } from "./format";

export type CloseoutPayload = {
  plan_id: number;
  index: number;
  kind: "accept" | "stop" | "accept_reply" | "decline" | "cancel_interview";
  target_id: number;
  application_id?: number;
  offer_id?: number;
  interview_id?: number;
  stopper?: string;
  pending?: string[];
  delivery?: "boss" | "copy" | "open_message";
  text?: string;
  message_id?: number;
  thread_key?: string;
};

export const payloadOf = (item: Item) => item.payload as CloseoutPayload;
export const planOf = (card: Proposal) => (card.items[0] ? payloadOf(card.items[0]).plan_id : 0);

// 勾选和改过的文案；提交时只带变了的条目，文案改动放进完整的条目 JSON 里
export function useCloseoutDraft(card: Proposal) {
  const [checked, setChecked] = useState(() => card.items.map((i) => i.checked));
  const [texts, setTexts] = useState<Record<number, string>>({});
  const edits = (): ItemEdit[] => {
    const list: ItemEdit[] = [];
    card.items.forEach((item, index) => {
      const edit: ItemEdit = { index };
      // 第 0 条始终勾上：不接受就不执行其余各项
      const on = index === 0 ? true : (checked[index] ?? item.checked);
      if (on !== item.checked) edit.checked = on;
      const text = texts[index];
      if (text !== undefined && text !== payloadOf(item).text) edit.payload = { ...payloadOf(item), text };
      if (edit.checked !== undefined || edit.payload !== undefined) list.push(edit);
    });
    return list;
  };
  return { checked, setChecked, texts, setTexts, edits };
}

export type CloseoutDraft = ReturnType<typeof useCloseoutDraft>;

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <div className="mt-6 mb-1 text-xs leading-4 font-semibold text-t2">{title}</div>
      {children}
    </>
  );
}

// 「只作用于「后端开发 · 校招」方向」
export function CloseoutScope({ card }: { card: Proposal }) {
  const { targets } = useTargets();
  const id = card.items[0] ? payloadOf(card.items[0]).target_id : 0;
  const target = targets.find((t) => t.id === id);
  if (!target) return null;
  return (
    <div className="mt-1 text-t2">
      只作用于「{target.name} · {jobTypeLabel[target.job_type] ?? target.job_type}」方向
    </div>
  );
}

export function CloseoutBody({ card, draft }: { card: Proposal; draft: CloseoutDraft }) {
  const rows = card.items.map((item, index) => ({ item, index, p: payloadOf(item) })).slice(1);
  const stops = rows.filter((r) => r.p.kind === "stop");
  const copies = rows.filter((r) => r.p.kind !== "stop" && r.p.delivery === "copy");
  const originals = rows.filter((r) => r.p.kind !== "stop" && r.p.delivery === "open_message");
  const chats = rows.filter((r) => r.p.kind !== "stop" && r.p.delivery === "boss");
  const row = (r: (typeof rows)[number], meta: string, draftText: boolean) => (
    <DraftRow
      key={r.index}
      label={r.p.kind === "stop" ? (r.p.stopper ?? r.item.summary) : r.item.summary}
      meta={meta}
      checked={draft.checked[r.index] ?? r.item.checked}
      onCheck={(v) => draft.setChecked((c) => c.map((x, j) => (j === r.index ? v : x)))}
      text={draftText ? (draft.texts[r.index] ?? r.p.text ?? "") : undefined}
      onText={(t) => draft.setTexts((x) => ({ ...x, [r.index]: t }))}
    />
  );
  return (
    <div>
      {stops.length > 0 && (
        <Group title="停止">{stops.map((r) => row(r, (r.p.pending ?? []).join("、"), false))}</Group>
      )}
      {copies.length > 0 && (
        <Group title="起草，复制后在邮箱里发送">{copies.map((r) => row(r, "邮件", true))}</Group>
      )}
      {originals.length > 0 && <Group title="在原邮件中处理">{originals.map((r) => row(r, "邮件", false))}</Group>}
      {chats.length > 0 && <Group title="起草，确认后发送">{chats.map((r) => row(r, "BOSS 消息", true))}</Group>}
      <div className="mt-5 flex items-center gap-2 text-t2">
        <Archive className="size-4 stroke-[1.5]" />
        资料、简历、面经和投递记录全部保留
      </div>
    </div>
  );
}

function DraftRow({
  label,
  meta,
  checked,
  onCheck,
  text,
  onText,
}: {
  label: string;
  meta: string;
  checked: boolean;
  onCheck: (v: boolean) => void;
  text?: string;
  onText: (t: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div className={cn(!checked && "text-t2")}>
      <label className="grid h-8 grid-cols-[24px_1fr_auto] items-center gap-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onCheck(e.target.checked)}
          className="size-4 justify-self-center accent-t1"
        />
        <span className="truncate">{label}</span>
        <span className="truncate text-t2">{meta}</span>
      </label>
      {text !== undefined &&
        checked &&
        (editing ? (
          <textarea
            aria-label={`${label}的文案`}
            value={text}
            rows={3}
            autoFocus
            onChange={(e) => onText(e.target.value)}
            onBlur={() => setEditing(false)}
            className="mt-1 mb-2 ml-8 block w-[calc(100%-32px)] resize-none rounded-lg bg-fill px-3 py-2 leading-6 outline-none focus:bg-raised focus:shadow-[0_0_0_1.5px_var(--t1)]"
          />
        ) : (
          <button
            type="button"
            aria-label={`修改${label}的文案`}
            onClick={() => setEditing(true)}
            className="mb-1 ml-6 block w-[calc(100%-24px)] rounded-md px-2 py-1 text-left text-t2 outline-none transition-colors duration-120 ease-ui hover:bg-hover hover:text-t1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
          >
            <span className="line-clamp-2">{text}</span>
          </button>
        ))}
    </div>
  );
}

// ---- 确认之后：每条的执行结果；邮件草稿在这里复制 ----

const statusLabel: Record<string, string> = {
  queued: "排队中",
  running: "执行中",
  waiting_user: "等待处理",
  done: "已完成",
  canceled: "已取消",
  skipped: "未执行",
  stale: "对象已变化，未执行",
  failed: "未完成",
  intended: "待发送",
  clicked: "已发送，待核实",
  confirmed: "已发送",
  unknown: "发送结果不明",
};

const settled = new Set(["done", "copy", "open_message", "canceled", "skipped", "stale", "failed", "confirmed", "unknown"]);

export function useCloseoutResult(planID: number, enabled: boolean) {
  return useQuery({
    queryKey: ["closeout", "result", planID],
    queryFn: () => Offers.closeoutResult(planID),
    enabled: enabled && planID > 0,
    meta: { tables: ["settings", "tasks", "outward_actions", "proposals"] },
    refetchInterval: (q) => (q.state.data?.items.every((i) => settled.has(i.status)) ? false : 1500),
  });
}

export function CloseoutResults({ card }: { card: Proposal }) {
  const result = useCloseoutResult(planOf(card), true);
  if (result.error) return <p className="mt-4 mb-0 text-seal">{message(result.error)}</p>;
  const items = result.data?.items ?? [];
  return (
    <div className="mt-6 flex flex-col gap-1">
      {items.map((r) => {
        const item = card.items[r.index];
        if (!item) return null;
        return <ResultRow key={r.index} item={item} result={r} />;
      })}
    </div>
  );
}

function ResultRow({ item, result }: { item: Item; result: CloseoutItemResult }) {
  const p = payloadOf(item);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const label = p.kind === "stop" ? `停止 · ${p.stopper ?? ""}` : item.summary;
  return (
    <div>
      <div className="grid min-h-8 grid-cols-[1fr_auto] items-center gap-3">
        <span className="truncate">{label}</span>
        {result.status === "copy" ? (
          <Button
            size="sm"
            onClick={async () => {
              setError(undefined);
              try {
                await navigator.clipboard.writeText(result.text ?? "");
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              } catch (e) {
                setError(message(e));
              }
            }}
          >
            {copied && <Check className="size-4" />}
            {copied ? "已复制" : "复制"}
          </Button>
        ) : result.status === "open_message" && p.message_id ? (
          <Button size="sm" onClick={() => setOpen((o) => !o)}>
            {open ? "收起原邮件" : "打开原邮件"}
          </Button>
        ) : (
          <span className={cn("text-t2", (result.status === "failed" || result.status === "unknown") && "text-seal")}>
            {statusLabel[result.status] ?? result.status}
          </span>
        )}
      </div>
      {result.status === "copy" && result.text && (
        <p className="m-0 mt-1 mb-2 rounded-lg bg-fill px-3 py-2 whitespace-pre-wrap">{result.text}</p>
      )}
      {open && p.message_id && <OriginalMessage id={p.message_id} />}
      {error && <p className="m-0 mt-1 text-seal">{error}</p>}
    </div>
  );
}

// 原邮件只在本机显示
function OriginalMessage({ id }: { id: number }) {
  const msg = useQuery({ queryKey: ["message", id], queryFn: () => Agenda.message(id) });
  if (msg.error) return <p className="m-0 mt-1 text-seal">{message(msg.error)}</p>;
  if (!msg.data) return null;
  const m = msg.data;
  return (
    <div className="mt-1 mb-2 rounded-xl bg-fill px-4 py-3">
      {m.subject && <div className="font-medium">{m.subject}</div>}
      <p className="m-0 mt-1 whitespace-pre-wrap">{m.body}</p>
      <div className="mt-2 flex justify-between text-xs leading-4 text-t2">
        <span>{m.sender ?? "邮件"}</span>
        <span className="num">{mdhm(m.received_at)}</span>
      </div>
    </div>
  );
}
