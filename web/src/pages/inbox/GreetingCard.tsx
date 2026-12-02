// 招呼语卡片（12-02，G6）：「BOSS 打招呼」确认卡（outward.greet，同意后按级别发送）和「招呼语草稿」（outreach.draft，只保留不发）。
// 每条可直接改字；后端给了备选时有「换一句」，在正文和备选之间轮换（发送前后端按该备选的引用再核一遍）。
// 下面一行小字是字数、依据几条经历（悬停看编号）；超过 90 字标红（后端硬拦 90，超过 75 扣分）。
import { Check, Copy, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Title } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Inbox as InboxApi, type GreetingAlternative, type Proposal } from "@/mygo";
import type { CardViewProps } from "./registry";

type Payload = {
  text?: string;
  alternatives?: GreetingAlternative[];
  claim_codes?: string[];
  status?: string;
  reason?: string;
};

const MAX = 90;
const pad = (n: number) => String(n).padStart(2, "0");
function when(ms: number) {
  const d = new Date(ms);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

const payloadOf = (card: Proposal, i: number) => (card.items[i]?.payload ?? {}) as Payload;

// 正文排第一，备选按分数在后；去掉和正文相同的
function options(p: Payload) {
  const first = { text: p.text ?? "", claim_codes: p.claim_codes ?? [] };
  const rest = (p.alternatives ?? [])
    .filter((a) => a.text && a.text !== first.text)
    .sort((a, b) => (b.score?.total ?? 0) - (a.score?.total ?? 0));
  return [first, ...rest];
}

export const greetingRowSub = (card: Proposal) => {
  const n = card.items.length;
  return n > 1 ? `${card.items[0]?.summary ?? ""} 等 ${n} 条` : (card.items[0]?.summary ?? "");
};

export function GreetingCard({ card, busy, error, decide }: CardViewProps) {
  const send = card.kind === "outward.greet";
  const pending = card.status === "pending";
  const [checked, setChecked] = useState(() => card.items.map((i) => i.checked));
  const [texts, setTexts] = useState(() => card.items.map((_, i) => payloadOf(card, i).text ?? ""));
  const [picks, setPicks] = useState(() => card.items.map(() => 0));
  const [copied, setCopied] = useState<number>();
  const n = checked.filter(Boolean).length;
  const pick = send && card.items.length > 1;

  const swap = (i: number) => {
    const list = options(payloadOf(card, i));
    const next = ((picks[i] ?? 0) + 1) % list.length;
    setPicks((p) => p.map((x, j) => (j === i ? next : x)));
    setTexts((t) => t.map((x, j) => (j === i ? (list[next]?.text ?? x) : x)));
  };

  const approve = () =>
    decide(() =>
      InboxApi.approve(card.id, {
        updated_at: card.updated_at,
        edits: card.items
          .map((item, index) => {
            const original = payloadOf(card, index).text ?? "";
            const edit: { index: number; checked?: boolean; payload?: unknown } = { index };
            if ((checked[index] ?? true) !== item.checked) edit.checked = checked[index];
            // 只换正文，其余字段原样带回（后端只允许改招呼语）
            if (texts[index] !== original) edit.payload = { ...(item.payload as object), text: texts[index] };
            return edit;
          })
          .filter((e) => e.checked !== undefined || e.payload !== undefined),
      }),
    );

  return (
    <div>
      <Title meta={`${send ? "打招呼" : "草稿"} · ${when(card.created_at)}${card.expires_at ? ` · ${when(card.expires_at)} 过期` : ""}`}>
        {card.title}
      </Title>
      <p className="mt-2 mb-0 text-t2">
        {send
          ? "同意后按设置里的级别去 BOSS 发出勾上的几条；可以先改字或换一句。"
          : "只保留草稿，不会发出。可以改字、换一句，再复制到 BOSS 里自己发。"}
      </p>
      <div className="mt-6 flex flex-col gap-4">
        {card.items.map((item, i) => {
          const p = payloadOf(card, i);
          const list = options(p);
          const current = list[picks[i] ?? 0] ?? { text: p.text ?? "", claim_codes: [] };
          const on = checked[i] ?? true;
          const text = texts[i] ?? "";
          const count = [...text].length;
          const edited = text !== current.text;
          return (
            <div key={i} className={cn(pick && "grid grid-cols-[22px_minmax(0,1fr)] gap-x-3", !on && "text-t2")}>
              {pick && (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  aria-label={`选中${item.summary}`}
                  disabled={!pending}
                  onClick={() => setChecked((c) => c.map((x, j) => (j === i ? !x : x)))}
                  className={cn(
                    "mt-px grid size-[22px] place-items-center rounded-full outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
                    on ? "bg-t1 text-on-ink" : "shadow-[inset_0_0_0_1.5px_var(--edge)]",
                  )}
                >
                  {on && <Check className="size-3.5 stroke-[2.5]" />}
                </button>
              )}
              <div className="min-w-0">
                <span className="block truncate font-medium">{item.summary}</span>
                <textarea
                  aria-label={`${item.summary}的招呼语`}
                  value={text}
                  rows={3}
                  readOnly={!pending}
                  onChange={(e) => setTexts((t) => t.map((x, j) => (j === i ? e.target.value : x)))}
                  className="mt-2 block w-full resize-none rounded-lg bg-fill px-3 py-2 leading-6 outline-none focus:bg-raised focus:shadow-[0_0_0_1.5px_var(--t1)]"
                />
                <div className="mt-1.5 flex items-center gap-3 text-xs text-t2">
                  <span className={cn("num", count > MAX && "text-seal")}>
                    {count}/{MAX}
                  </span>
                  {!edited && current.claim_codes.length > 0 && (
                    <span title={current.claim_codes.join(" · ")}>依据 {current.claim_codes.length} 条经历</span>
                  )}
                  {edited && <span>已改字，发送前会再核对一遍</span>}
                  <span className="flex-1" />
                  {pending && list.length > 1 && (
                    <button
                      type="button"
                      className="flex items-center gap-1 hover:text-t1"
                      onClick={() => swap(i)}
                    >
                      <RefreshCw className="size-3.5" />
                      换一句 <span className="num">{(picks[i] ?? 0) + 1}/{list.length}</span>
                    </button>
                  )}
                  {!send && (
                    <button
                      type="button"
                      className="flex items-center gap-1 hover:text-t1"
                      onClick={() =>
                        void navigator.clipboard.writeText(text).then(() => {
                          setCopied(i);
                          setTimeout(() => setCopied(undefined), 1500);
                        })
                      }
                    >
                      {copied === i ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                      {copied === i ? "已复制" : "复制"}
                    </button>
                  )}
                </div>
                {p.status === "needs_edit" && p.reason && <p className="mt-1.5 mb-0 text-xs text-seal">{p.reason}</p>}
                {item.result && (
                  <p className="mt-1.5 mb-0 text-xs text-t2">{item.result.message ?? item.result.status}</p>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {pending && (
        <div className="mt-6 flex gap-2">
          <Button
            variant="primary"
            disabled={busy || (send && n === 0) || texts.some((t, i) => (checked[i] ?? true) && [...t].length > MAX)}
            onClick={approve}
          >
            {send ? (n === card.items.length ? "同意发送" : `发送 ${n} 条`) : "保留"}
          </Button>
          <Button variant="text" disabled={busy} onClick={() => decide(() => InboxApi.reject(card.id))}>
            {send ? "都不发" : "不要"}
          </Button>
        </div>
      )}
      {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
    </div>
  );
}
