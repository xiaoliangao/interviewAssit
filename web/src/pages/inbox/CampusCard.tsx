// 「校招信息 · 新增 N 条」（12-02，feeds.campus）：信息源这次检查里新出现、和当前方向相关的校招条目。
// 逐条可勾；同意后对勾上的每条：网申入口是招聘网站的加进校招官网清单、有截止日期的进日程、有公告的排一次规则提取。
// 没勾的记已看。链接在 App 的浏览器里打开。
import { Check } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Title } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Inbox as InboxApi, Jobs as jobsApi, type Proposal } from "@/mygo";
import type { CardViewProps } from "./registry";

type Payload = {
  post_id: number;
  company?: string;
  position?: string;
  job_type?: string;
  cohort?: string;
  location?: string;
  deadline?: string;
  deadline_raw?: string;
  apply_url?: string;
  announcement_url?: string;
  reason?: string;
};

const payload = (card: Proposal, i: number) => (card.items[i]?.payload ?? {}) as Payload;

export const campusRowSub = (card: Proposal) =>
  card.items
    .slice(0, 3)
    .map((_, i) => payload(card, i).company)
    .filter(Boolean)
    .join("、") + (card.items.length > 3 ? " 等" : "");

const pad = (n: number) => String(n).padStart(2, "0");
function when(ms: number) {
  const d = new Date(ms);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

function deadline(p: Payload) {
  if (!p.deadline) return p.deadline_raw ?? "";
  return `${p.deadline.slice(5)} 截止`;
}

export function CampusCard({ card, busy, error, decide }: CardViewProps) {
  const navigate = useNavigate();
  const [checked, setChecked] = useState(() => card.items.map((i) => i.checked));
  const pending = card.status === "pending";
  const n = checked.filter(Boolean).length;
  return (
    <div>
      <Title meta={`信息源 · ${when(card.created_at)}${card.expires_at ? ` · ${when(card.expires_at)} 过期` : ""}`}>
        {card.title}
      </Title>
      <p className="mt-2 mb-0 text-t2">
        同意后：网申入口是招聘网站的加进校招官网清单，有截止日期的进日程，有公告的提取校招规则。
      </p>
      <div className="mt-6 flex flex-col gap-1">
        {card.items.map((item, i) => {
          const p = payload(card, i);
          const on = checked[i] ?? true;
          return (
            <div
              key={i}
              className={cn(
                "-mx-3 grid grid-cols-[22px_minmax(0,1fr)_auto] items-start gap-x-3 rounded-xl px-3 py-2.5",
                !on && "text-t2",
              )}
            >
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                aria-label={`选中${p.company ?? ""}`}
                disabled={!pending}
                onClick={() => setChecked((c) => c.map((x, j) => (j === i ? !x : x)))}
                className={cn(
                  "mt-px grid size-[22px] place-items-center rounded-full outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
                  on ? "bg-t1 text-on-ink" : "shadow-[inset_0_0_0_1.5px_var(--edge)]",
                )}
              >
                {on && <Check className="size-3.5 stroke-[2.5]" />}
              </button>
              <span className="min-w-0">
                <span className="block truncate font-medium">{p.company}</span>
                <span className="block truncate text-t2">
                  {[p.position, p.job_type, p.cohort, p.location].filter(Boolean).join(" · ")}
                </span>
                {p.reason && <span className="mt-0.5 block text-xs text-t2">{p.reason}</span>}
                <span className="mt-1 flex gap-3 text-xs">
                  {p.apply_url && /^https?:\/\//.test(p.apply_url) && (
                    <LinkButton url={p.apply_url}>网申入口</LinkButton>
                  )}
                  {p.announcement_url && <LinkButton url={p.announcement_url}>网申公告</LinkButton>}
                  <button
                    type="button"
                    className="text-t2 hover:text-t1"
                    onClick={() => navigate(`/jobs/campus/${p.post_id}`)}
                  >
                    详情
                  </button>
                </span>
              </span>
              <span className="num pt-px text-xs text-t2">{deadline(p)}</span>
              {item.result && (
                <span className="col-start-2 text-xs text-t2">{item.result.message ?? item.result.status}</span>
              )}
            </div>
          );
        })}
      </div>
      {pending && (
        <div className="mt-6 flex gap-2">
          <Button
            variant="primary"
            disabled={busy || n === 0}
            onClick={() =>
              decide(() =>
                InboxApi.approve(card.id, {
                  updated_at: card.updated_at,
                  edits: card.items
                    .map((item, index) => ({ index, checked: checked[index] ?? true, was: item.checked }))
                    .filter((e) => e.checked !== e.was)
                    .map(({ index, checked }) => ({ index, checked })),
                }),
              )
            }
          >
            {n === card.items.length ? "同意" : `同意 ${n} 条`}
          </Button>
          <Button variant="text" disabled={busy} onClick={() => decide(() => InboxApi.reject(card.id))}>
            都不要
          </Button>
        </div>
      )}
      {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
    </div>
  );
}

function LinkButton({ url, children }: { url: string; children: string }) {
  return (
    <button type="button" className="text-t2 underline decoration-edge underline-offset-4 hover:text-t1" title={url} onClick={() => void jobsApi.openSource(url)}>
      {children}
    </button>
  );
}
