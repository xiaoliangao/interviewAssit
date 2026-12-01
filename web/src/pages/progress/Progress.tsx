// 进度（PRG-18、19，原型 r5/progress）：四个数、投递漏斗、按渠道和方向的回复率、近期安排、本月花费。
// 图表只用墨色一种；右上角切成表格。结案满 20 个才有分数分布和过线分建议，过线分只由你调。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Calendar,
  CalendarClock,
  ChartColumn,
  type LucideIcon,
  PencilLine,
  Table,
  Trophy,
  Video,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useNavigate } from "react-router";
import { Empty, Page } from "@/components/layout";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  Dashboard,
  type Distribution,
  type FunnelRow,
  type ReplyRate,
  type Report,
  type Upcoming,
} from "@/mygo";
import { hm, mdWeek, percent, yuan } from "@/pages/offers/format";
import { message } from "@/pages/profile/catalog";

type Period = "week" | "month" | "all";

const periods: { value: Period; label: string }[] = [
  { value: "week", label: "本周" },
  { value: "month", label: "本月" },
  { value: "all", label: "全部" },
];

const agendaIcon: Record<string, LucideIcon> = {
  interview: Video,
  deadline: CalendarClock,
  assessment: PencilLine,
  offer_reply: Trophy,
};

export function Progress() {
  const [period, setPeriod] = useState<Period>("month");
  const [table, setTable] = useState(false);
  const report = useQuery({
    queryKey: ["dashboard", period],
    queryFn: () => Dashboard.summary(period),
    meta: {
      tables: [
        "jobs",
        "job_scores",
        "applications",
        "app_events",
        "interviews",
        "messages",
        "usage",
        "agenda_items",
        "settings",
      ],
    },
  });
  const r = report.data;

  return (
    <Page
      toolbar={
        <>
          <span className="w-8 flex-none" />
          <Segmented
            className="no-drag"
            value={period}
            options={periods}
            onChange={setPeriod}
          />
          <span className="flex-1" />
          <Button
            variant="icon"
            className="no-drag"
            aria-label={table ? "看成图表" : "看成表格"}
            aria-pressed={table}
            onClick={() => setTable((t) => !t)}
          >
            {table ? <ChartColumn /> : <Table />}
          </Button>
        </>
      }
    >
      {!r ? (
        <Empty>{report.error ? message(report.error) : null}</Empty>
      ) : (
        <div className="px-12 pt-4 pb-24">
          <Counts report={r} />
          {table ? <Tables report={r} /> : <Charts report={r} />}
        </div>
      )}
    </Page>
  );
}

function Counts({ report }: { report: Report }) {
  const navigate = useNavigate();
  const c = report.counts;
  return (
    <div className="grid grid-cols-4 gap-6">
      <Count value={c.applied} label="投递" />
      <Count value={c.replied} extra={c.applied > 0 ? percent(c.reply_rate) : undefined} label="已回复" />
      <Count value={c.interview} label="面试" />
      <button
        type="button"
        aria-label="Offer 对比"
        onClick={() => navigate("/offers")}
        className="-m-2 rounded-lg p-2 text-left outline-none transition-colors duration-120 ease-ui hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
      >
        <Count value={c.offer} label="Offer" />
      </button>
    </div>
  );
}

function Count({ value, extra, label }: { value: number; extra?: string; label: string }) {
  return (
    <div>
      <span className="text-[28px] leading-8 font-semibold tracking-[-0.02em] tabular-nums">{value}</span>
      {extra && <span className="num ml-2 text-xs leading-5 text-t2">{extra}</span>}
      <div className="mt-1 text-t2">{label}</div>
    </div>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h4 className="m-0 mb-4 text-sm leading-5 font-semibold">{children}</h4>;
}

function Charts({ report }: { report: Report }) {
  return (
    <>
      <div className="mt-12 grid grid-cols-2 gap-16">
        <div>
          <Heading>投递漏斗</Heading>
          {report.funnel.map((row, i) => (
            <FunnelBar
              key={row.key}
              row={row}
              max={report.funnel[0]?.count ?? 0}
              prev={i > 0 ? report.funnel[i - 1] : undefined}
            />
          ))}
          <Feedback report={report} />
        </div>
        <div>
          <Heading>回复率</Heading>
          {report.by_channel.length + report.by_target.length === 0 ? (
            <p className="m-0 text-t2">无记录</p>
          ) : (
            <>
              {report.by_channel.map((r) => (
                <Meter key={r.key} rate={r} />
              ))}
              {report.by_channel.length > 0 && report.by_target.length > 0 && <div className="h-4" />}
              {report.by_target.map((r) => (
                <Meter key={r.key} rate={r} />
              ))}
            </>
          )}
        </div>
      </div>
      <div className="mt-12 grid grid-cols-2 gap-16">
        <Schedule items={report.upcoming} />
        <Cost report={report} />
      </div>
    </>
  );
}

function FunnelBar({ row, max, prev }: { row: FunnelRow; max: number; prev?: FunnelRow }) {
  const width = max > 0 ? (row.count / max) * 100 : 0;
  return (
    <div
      tabIndex={0}
      className="group grid h-8 grid-cols-[64px_1fr] items-center gap-3 rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
    >
      <span className="truncate text-t2">{row.label}</span>
      <span className="relative flex h-5 items-center pr-10">
        <span
          className="h-5 min-w-0.5 rounded-r bg-t1 transition-colors duration-120 ease-ui group-hover:bg-ink-press"
          style={{ width: `${width}%` }}
        />
        <span className="num ml-2 text-xs leading-5">{row.count}</span>
        <span className="pointer-events-none absolute -top-1.5 left-24 z-10 hidden rounded-lg bg-raised px-3 py-2 text-xs leading-4 whitespace-nowrap shadow-[0_0_0_0.5px_var(--edge),0_4px_12px_var(--shade)] group-hover:block group-focus-visible:block">
          <b className="font-semibold">{row.count}</b> {row.label}
          {prev && prev.count > 0 && ` · 占${prev.label}的 ${percent(row.count / prev.count)}`}
        </span>
      </span>
    </div>
  );
}

// 回流（PRG-19）：结案满 20 个才有；只给建议，点了才改过线分
function Feedback({ report }: { report: Report }) {
  const client = useQueryClient();
  const [error, setError] = useState<string>();
  const f = report.feedback;
  if (!f) return null;
  const suggested = f.suggested_threshold;
  const both = f.interviewed.average !== undefined && f.no_reply.average !== undefined;
  return (
    <div className="mt-4">
      <div className="flex items-center gap-2 text-t2">
        {both && (
          <span>
            进入面试的简历分平均 {f.interviewed.average}，未回复的平均 {f.no_reply.average}
          </span>
        )}
        {suggested !== undefined && suggested !== report.threshold && (
          <Button
            className="ml-auto"
            onClick={async () => {
              setError(undefined);
              try {
                await Dashboard.setThreshold(suggested);
                await client.invalidateQueries({ queryKey: ["dashboard"] });
              } catch (e) {
                setError(message(e));
              }
            }}
          >
            将过线分调整为 {suggested}
          </Button>
        )}
      </div>
      {error && <p className="mt-2 mb-0 text-seal">{error}</p>}
      <div className="mt-4 grid grid-cols-2 gap-6">
        <Histogram label="进入面试" dist={f.interviewed} max={peak(f.interviewed, f.no_reply)} />
        <Histogram label="未回复" dist={f.no_reply} max={peak(f.interviewed, f.no_reply)} />
      </div>
    </div>
  );
}

function peak(...dists: Distribution[]) {
  return Math.max(1, ...dists.flatMap((d) => d.bins.map((b) => b.count)));
}

// 分数分布：两组同一种墨色，各画一张（不叠色）
function Histogram({ label, dist, max }: { label: string; dist: Distribution; max: number }) {
  return (
    <div>
      <div className="flex justify-between text-xs leading-4 text-t2">
        <span>{label}</span>
        <span className="num">{dist.scored}</span>
      </div>
      <div className="mt-2 flex h-10 items-end gap-0.5">
        {dist.bins.map((b) => (
          <span
            key={b.min}
            title={`${b.min}–${b.max} 分：${b.count}`}
            className="flex h-full flex-1 items-end"
          >
            <span
              className="w-full rounded-t bg-t1"
              style={{ height: b.count > 0 ? `${Math.max((b.count / max) * 100, 6)}%` : 0 }}
            />
          </span>
        ))}
      </div>
      <div className="num mt-1 flex justify-between text-xs leading-4 text-t2">
        <span>0</span>
        <span>100</span>
      </div>
    </div>
  );
}

function Meter({ rate }: { rate: ReplyRate }) {
  return (
    <div
      className="grid h-8 grid-cols-[96px_1fr_72px] items-center gap-3"
      title={rate.total > 0 ? `回复率 ${percent(rate.rate)}` : undefined}
    >
      <span className="truncate text-t2">{rate.label}</span>
      <span className="h-2 overflow-hidden rounded bg-fill">
        <i className="block h-full rounded bg-t1" style={{ width: `${rate.rate * 100}%` }} />
      </span>
      <span className="num text-right text-xs leading-5">
        {rate.replied} / {rate.total}
      </span>
    </div>
  );
}

function Schedule({ items }: { items: Upcoming[] }) {
  const navigate = useNavigate();
  return (
    <div>
      <Heading>近期安排</Heading>
      {items.length === 0 ? (
        <p className="m-0 text-t2">无安排</p>
      ) : (
        <div className="flex flex-col gap-1">
          {items.map((u) => {
            const Icon = agendaIcon[u.kind] ?? Calendar;
            return (
              <button
                key={u.id}
                type="button"
                onClick={() => navigate(`/agenda?item=${u.id}`)}
                className="-mx-2 grid h-8 grid-cols-[88px_24px_1fr_auto] items-center gap-2 rounded-md px-2 text-left outline-none transition-colors duration-120 ease-ui hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
              >
                <span className="num text-xs leading-5 text-t2">{mdWeek(u.starts_at)}</span>
                <Icon className="size-4 stroke-[1.5] text-t2" />
                <span className="truncate">{u.title}</span>
                <span className="num text-xs leading-5 text-t2">{u.all_day ? "全天" : hm(u.starts_at)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Cost({ report }: { report: Report }) {
  const c = report.monthly_cost;
  const used = c.limit_micro_cny > 0 ? Math.min(c.total_micro_cny / c.limit_micro_cny, 1) : 0;
  return (
    <div>
      <Heading>花费</Heading>
      <div className="text-[28px] leading-8 font-semibold tabular-nums">
        {yuan(c.total_micro_cny)}
        <span className="ml-1 text-sm leading-5 font-normal text-t2">/ {yuan(c.limit_micro_cny)} 本月上限</span>
      </div>
      <div className="mt-3 mb-4 h-2 overflow-hidden rounded bg-fill">
        <i className={cn("block h-full rounded", used >= 1 ? "bg-seal" : "bg-t1")} style={{ width: `${used * 100}%` }} />
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-y-1 text-t2">
        {c.by_purpose.map((p) => (
          <CostLine key={p.key} label={p.label} micro={p.cost_micro_cny} unknown={p.unknown_price_calls} />
        ))}
      </div>
    </div>
  );
}

function CostLine({ label, micro, unknown }: { label: string; micro: number; unknown: number }) {
  return (
    <>
      <span>{label}</span>
      <span className="num text-right text-xs leading-5 text-t1">
        {yuan(micro)}
        {unknown > 0 && <span className="text-t2">，另 {unknown} 次单价未知</span>}
      </span>
    </>
  );
}

// 看成表格：和图表同一份数，给读屏和要抄数的时候用
function Tables({ report }: { report: Report }) {
  const funnel = report.funnel;
  return (
    <div className="mt-12 flex flex-col gap-12">
      <DataTable
        title="投递漏斗"
        head={["阶段", "数量", "占上一阶段"]}
        rows={funnel.map((r, i) => {
          const prev = funnel[i - 1];
          return [r.label, String(r.count), prev && prev.count > 0 ? percent(r.count / prev.count) : "—"];
        })}
      />
      <DataTable
        title="回复率"
        head={["渠道或方向", "已回复", "投递", "回复率"]}
        rows={[...report.by_channel, ...report.by_target].map((r) => [
          r.label,
          String(r.replied),
          String(r.total),
          r.total > 0 ? percent(r.rate) : "—",
        ])}
      />
      <DataTable
        title="近期安排"
        head={["日期", "事项", "时间"]}
        rows={report.upcoming.map((u) => [mdWeek(u.starts_at), u.title, u.all_day ? "全天" : hm(u.starts_at)])}
      />
      <DataTable
        title="本月花费"
        head={["用途", "金额", "调用次数", "单价未知"]}
        rows={[
          ...report.monthly_cost.by_purpose.map((p) => [
            p.label,
            yuan(p.cost_micro_cny),
            String(p.calls),
            String(p.unknown_price_calls),
          ]),
          ["合计", yuan(report.monthly_cost.total_micro_cny), "", ""],
          ["本月上限", yuan(report.monthly_cost.limit_micro_cny), "", ""],
        ]}
      />
    </div>
  );
}

function DataTable({ title, head, rows }: { title: string; head: string[]; rows: string[][] }) {
  return (
    <section>
      <Heading>{title}</Heading>
      <table className="w-full border-collapse text-left">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} className={cn("h-8 pr-6 text-xs leading-4 font-semibold text-t2", i > 0 && "text-right")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, i) => (
                <td key={i} className={cn("h-8 pr-6", i > 0 && "num text-right text-xs leading-5")}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
