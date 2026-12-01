// 设置 · 用量（12-01 由「花费」改来：不计费，只看调用次数和 token）。数据来自 Usage.month()（usage 表本月的汇总）。
// 图表按调用次数或 token 画，一条轴。系列只用墨色的四档深浅（t1 的 100% / 60% / 35% / 15%），每个图都有图例。
// 宽度够（≥ 880）分两栏：左边本月、按任务、最近调用，右边每日趋势、缓存命中、按模型；不够时一栏，顺序是
// 本月、每日趋势、按任务、按模型、缓存命中、最近调用。
import { useQuery } from "@tanstack/react-query";
import { Activity, BarChart3, Cpu, Gauge, History, ListTree } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Title } from "@/components/layout";
import { Segmented } from "@/components/segmented";
import { cn } from "@/lib/utils";
import {
  type UsageCall,
  type UsageDay,
  type UsageGroup,
  type UsageMonth,
  Usage,
} from "@/mygo";
import { message } from "@/pages/profile/catalog";

// ── 数字写法 ──

function tokens(n: number) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e5) return `${Math.round(n / 1e3)}k`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

function percent(part: number, whole: number) {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—";
}

const pad = (n: number) => String(n).padStart(2, "0");

function when(ms: number) {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 系列：墨色四档。顺序固定，不随数据重排
const STEPS = [1, 0.6, 0.35, 0.15];
const ink = (i: number) => ({ fill: "var(--t1)", opacity: STEPS[i] ?? 0.15 });

type Series = "model" | "voice" | "jev" | "search";
const SERIES: { key: Series; label: string }[] = [
  { key: "model", label: "模型" },
  { key: "voice", label: "语音" },
  { key: "jev", label: "Jev" },
  { key: "search", label: "搜索" },
];

// ── 页面 ──

export function UsageSettings() {
  const month = useQuery({
    queryKey: ["usage", "month"],
    queryFn: () => Usage.month(),
    meta: { tables: ["usage"] },
  });
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const m = month.data;
  const wide = width >= 880;

  const cards = m && {
    summary: <Summary key="summary" m={m} />,
    daily: <Daily key="daily" m={m} />,
    tasks: <Groups key="tasks" title="按任务" icon={<ListTree />} groups={m.tasks} />,
    models: <Models key="models" groups={m.models} />,
    cache: <Cache key="cache" m={m} />,
    recent: <Recent key="recent" calls={m.recent} />,
  };

  return (
    <div ref={ref}>
      <Title meta={m && `${m.year} 年 ${m.month} 月`}>用量</Title>
      {month.error && (
        <p className="mt-4 mb-0 text-seal">{message(month.error)}</p>
      )}
      {cards &&
        (wide ? (
          <div className="mt-6 grid grid-cols-2 items-start gap-4">
            <div className="flex min-w-0 flex-col gap-4">
              {cards.summary}
              {cards.tasks}
              {cards.recent}
            </div>
            <div className="flex min-w-0 flex-col gap-4">
              {cards.daily}
              {cards.cache}
              {cards.models}
            </div>
          </div>
        ) : (
          <div className="mt-6 flex flex-col gap-4">
            {cards.summary}
            {cards.daily}
            {cards.tasks}
            {cards.models}
            {cards.cache}
            {cards.recent}
          </div>
        ))}
    </div>
  );
}

function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

function Card({
  icon,
  title,
  aside,
  children,
}: {
  icon: ReactNode;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 rounded-xl bg-bg p-4 shadow-[0_0_0_1px_var(--edge)]">
      <header className="flex min-h-7 items-center gap-2">
        <span className="text-t2 [&_svg]:size-4 [&_svg]:stroke-[1.5]">{icon}</span>
        <h4 className="m-0 mr-auto text-sm leading-5 font-semibold">{title}</h4>
        {aside}
      </header>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Swatch({ i }: { i: number }) {
  return (
    <svg aria-hidden width="8" height="8" className="flex-none">
      <rect width="8" height="8" rx="2" {...ink(i)} />
    </svg>
  );
}

function Toggle<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <Segmented
      value={value}
      options={options}
      onChange={onChange}
      className="[&_button]:h-6 [&_button]:px-2 [&_button]:text-xs"
    />
  );
}

// ── 1. 本月：调用次数、token 合计、缓存命中率、token 构成 ──

function Summary({ m }: { m: UsageMonth }) {
  const t = m.tokens;
  const input = t.uncached + t.cache_write + t.cache_read;
  const parts = [
    { label: "未命中输入", value: t.uncached },
    { label: "缓存写入", value: t.cache_write },
    { label: "缓存命中", value: t.cache_read },
    { label: "输出", value: t.output },
  ];
  const all = parts.reduce((s, p) => s + p.value, 0);
  return (
    <Card
      icon={<Activity />}
      title="本月"
      aside={
        <span className="num text-[28px] leading-8 font-semibold">
          {m.calls}
          <span className="ml-1 text-sm leading-5 font-normal text-t2">次调用</span>
        </span>
      }
    >
      <div className="flex flex-wrap gap-2">
        <Chip label="token" value={tokens(all)} />
        <Chip label="缓存命中" value={percent(t.cache_read, input)} />
      </div>
      <div className="mt-4 grid grid-cols-[88px_1fr] items-center gap-4">
        <Donut values={parts.map((p) => p.value)} />
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] leading-5">
          {parts.map((p, i) => (
            <li key={p.label} className="grid grid-cols-[8px_1fr_auto_40px] items-center gap-2">
              <Swatch i={i} />
              <span className="truncate">{p.label}</span>
              <span className="num text-t2">{tokens(p.value)}</span>
              <span className="num text-right text-t2">{percent(p.value, all)}</span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

function Chip({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-md bg-fill px-2 text-xs leading-4">
      <span className="text-t2">{label}</span>
      <span className="num">{value}</span>
    </span>
  );
}

// 环图：四段，段间留 2px 底色；全是 0 时只画底槽
function Donut({ values }: { values: number[] }) {
  const size = 88;
  const stroke = 12;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const total = values.reduce((s, v) => s + v, 0);
  let offset = 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="-rotate-90">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--fill)" strokeWidth={stroke} />
      {total > 0 &&
        values.map((v, i) => {
          const len = (v / total) * c;
          const gap = values.filter((x) => x > 0).length > 1 ? Math.min(2, len) : 0;
          const seg = (
            <circle
              key={i}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke="var(--t1)"
              strokeOpacity={STEPS[i]}
              strokeWidth={stroke}
              strokeDasharray={`${Math.max(0, len - gap)} ${c}`}
              strokeDashoffset={-offset}
            />
          );
          offset += len;
          return v > 0 ? seg : null;
        })}
    </svg>
  );
}

// ── 4. 每日趋势：按天叠起来的柱，调用次数或 token ──

type Metric = "calls" | "tokens";

function seriesValue(d: UsageDay, s: Series, metric: Metric) {
  return metric === "calls" ? d[s].calls : d[s].tokens;
}

function Daily({ m }: { m: UsageMonth }) {
  const [metric, setMetric] = useState<Metric>("calls");
  const [active, setActive] = useState(m.today);
  // 只画有数的系列
  const shown = SERIES.filter((s) =>
    m.daily.some((d) => seriesValue(d, s.key, metric) > 0),
  );
  const totals = m.daily.map((d) => shown.reduce((sum, s) => sum + seriesValue(d, s.key, metric), 0));
  const max = Math.max(...totals, 0);
  const day = m.daily[active - 1];
  const fmt = (v: number) => (metric === "calls" ? `${v} 次` : tokens(v));

  return (
    <Card
      icon={<BarChart3 />}
      title="每日趋势"
      aside={
        <Toggle
          value={metric}
          onChange={setMetric}
          options={[
            { value: "calls", label: "次数" },
            { value: "tokens", label: "token" },
          ]}
        />
      }
    >
      <Bars
        days={m.daily.length}
        today={m.today}
        active={active}
        onActive={setActive}
        max={max}
        top={max > 0 ? fmt(max) : ""}
        stack={(i) =>
          shown.map((s) => ({
            value: seriesValue(m.daily[i]!, s.key, metric),
            step: SERIES.findIndex((x) => x.key === s.key),
          }))
        }
        label={(i) => `${m.month} 月 ${i + 1} 日 ${fmt(totals[i] ?? 0)}`}
      />
      {shown.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs leading-4 text-t2">
          {shown.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <Swatch i={SERIES.findIndex((x) => x.key === s.key)} />
              {s.label}
            </span>
          ))}
        </div>
      )}
      {day && (
        <div className="num mt-3 flex flex-wrap gap-x-3 gap-y-1 rounded-md bg-fill px-3 py-2 text-xs leading-4">
          <span>
            {pad(m.month)}-{pad(day.day)}
          </span>
          {SERIES.map((s) => {
            const v = day[s.key];
            const value = metric === "calls" ? v.calls : v.tokens;
            if (value === 0) return null;
            const text = metric === "calls" ? `${value} 次` : tokens(value);
            return (
              <span key={s.key} className="text-t2">
                {s.label} <span className="text-t1">{text}</span>
              </span>
            );
          })}
          <span className="text-t2">
            调用 <span className="text-t1">{day.calls}</span>
          </span>
        </div>
      )}
    </Card>
  );
}

// 柱图：每天一格，命中区是整格高度；悬停或方向键选中一天。只有一条轴，最大值写在左上
function Bars({
  days,
  today,
  active,
  onActive,
  max,
  top,
  stack,
  label,
}: {
  days: number;
  today: number;
  active: number;
  onActive: (day: number) => void;
  max: number;
  top: string;
  stack: (i: number) => { value: number; step: number }[];
  label: (i: number) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const height = 112;
  const slot = width > 0 ? width / days : 0;
  const bar = Math.max(2, Math.min(14, slot - 3));
  const ticks = [1, 8, 15, 22, days];
  return (
    <div>
      <div className="flex h-4 items-center justify-between text-xs leading-4 text-t2">
        <span className="num">{top}</span>
      </div>
      <div
        ref={ref}
        role="listbox"
        tabIndex={0}
        aria-label="按天"
        aria-activedescendant={`spend-day-${active}`}
        className="relative mt-1 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
        style={{ height }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") onActive(Math.max(1, active - 1));
          else if (e.key === "ArrowRight") onActive(Math.min(days, active + 1));
          else return;
          e.preventDefault();
        }}
      >
        {width > 0 && (
          <svg width={width} height={height} className="absolute inset-0" aria-hidden>
            <line x1={0} x2={width} y1={height - 0.5} y2={height - 0.5} stroke="var(--edge)" />
            {Array.from({ length: days }, (_, i) => {
              const x = i * slot + (slot - bar) / 2;
              let y = height - 1;
              const segs = stack(i).filter((s) => s.value > 0);
              return (
                <g key={i}>
                  {i + 1 === active && (
                    <rect x={i * slot} y={0} width={slot} height={height - 1} fill="var(--hover)" />
                  )}
                  {segs.map((s, j) => {
                    const h = max > 0 ? (s.value / max) * (height - 4) : 0;
                    const gap = j > 0 ? 2 : 0;
                    y -= h;
                    const rect = (
                      <rect
                        key={j}
                        x={x}
                        y={y}
                        width={bar}
                        height={Math.max(1, h - gap)}
                        rx={Math.min(2, bar / 2)}
                        {...ink(s.step)}
                      />
                    );
                    return rect;
                  })}
                </g>
              );
            })}
          </svg>
        )}
        <div className="absolute inset-0 flex">
          {Array.from({ length: days }, (_, i) => (
            <div
              key={i}
              id={`spend-day-${i + 1}`}
              role="option"
              aria-selected={i + 1 === active}
              aria-label={label(i)}
              className="h-full flex-1"
              onPointerEnter={() => onActive(i + 1)}
            />
          ))}
        </div>
      </div>
      <div className="relative mt-1 h-4 text-xs leading-4 text-t2">
        {width > 0 &&
          ticks.map((d) => (
            <span
              key={d}
              className={cn("num absolute -translate-x-1/2", d === today && "text-t1")}
              style={{ left: (d - 0.5) * slot }}
            >
              {d}
            </span>
          ))}
      </div>
    </div>
  );
}

// ── 5. 缓存命中：每天模型输入里命中缓存的比例，0–100% ──

function Cache({ m }: { m: UsageMonth }) {
  const [active, setActive] = useState(m.today);
  const day = m.daily[active - 1];
  const input = m.daily.reduce((s, d) => s + d.input, 0);
  const read = m.daily.reduce((s, d) => s + d.cache_read, 0);
  return (
    <Card
      icon={<Gauge />}
      title="缓存命中"
      aside={<span className="num text-xs leading-4 text-t2">本月 {percent(read, input)}</span>}
    >
      <Bars
        days={m.daily.length}
        today={m.today}
        active={active}
        onActive={setActive}
        max={1}
        top="100%"
        stack={(i) => {
          const d = m.daily[i]!;
          return [{ value: d.input > 0 ? d.cache_read / d.input : 0, step: 1 }];
        }}
        label={(i) => `${m.month} 月 ${i + 1} 日 ${percent(m.daily[i]!.cache_read, m.daily[i]!.input)}`}
      />
      {day && (
        <div className="num mt-3 flex flex-wrap gap-x-3 rounded-md bg-fill px-3 py-2 text-xs leading-4">
          <span>
            {pad(m.month)}-{pad(day.day)}
          </span>
          <span className="text-t2">
            命中 <span className="text-t1">{percent(day.cache_read, day.input)}</span>
          </span>
          <span className="text-t2">
            输入 <span className="text-t1">{tokens(day.input)}</span>
          </span>
        </div>
      )}
    </Card>
  );
}

// ── 2. 按任务：横条、次数或 token ──

type GroupMetric = "calls" | "tokens";

function groupValue(g: UsageGroup, metric: GroupMetric) {
  return metric === "calls" ? g.calls : g.tokens;
}

function groupText(g: UsageGroup, metric: GroupMetric) {
  return metric === "calls" ? `${g.calls} 次` : tokens(g.tokens);
}

function Groups({
  title,
  icon,
  groups,
}: {
  title: string;
  icon: ReactNode;
  groups: UsageGroup[];
}) {
  const [metric, setMetric] = useState<GroupMetric>("calls");
  const [all, setAll] = useState(false);
  const sorted = [...groups].sort((a, b) => groupValue(b, metric) - groupValue(a, metric));
  const max = Math.max(...sorted.map((g) => groupValue(g, metric)), 0);
  const shown = all ? sorted : sorted.slice(0, 8);
  return (
    <Card
      icon={icon}
      title={title}
      aside={<GroupToggle value={metric} onChange={setMetric} />}
    >
      {groups.length === 0 ? (
        <Empty />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] leading-5">
          {shown.map((g) => (
            <li key={g.key} className="grid grid-cols-[minmax(0,10fr)_minmax(0,7fr)_88px] items-center gap-3">
              <span className="truncate">{g.label}</span>
              <span className="h-1.5 overflow-hidden rounded-full bg-fill">
                <span
                  className="block h-full rounded-full bg-t1"
                  style={{ width: max > 0 ? `${(groupValue(g, metric) / max) * 100}%` : 0 }}
                />
              </span>
              <span className="num truncate text-right text-t2">{groupText(g, metric)}</span>
            </li>
          ))}
        </ul>
      )}
      {sorted.length > 8 && (
        <button
          type="button"
          className="mt-2 rounded-md px-1 text-xs leading-5 text-t2 outline-none hover:text-t1 focus-visible:outline-2 focus-visible:outline-t1"
          onClick={() => setAll(!all)}
        >
          {all ? "收起" : `其余 ${sorted.length - 8} 项`}
        </button>
      )}
    </Card>
  );
}

function GroupToggle({
  value,
  onChange,
}: {
  value: GroupMetric;
  onChange: (v: GroupMetric) => void;
}) {
  return (
    <Toggle
      value={value}
      onChange={onChange}
      options={[
        { value: "calls", label: "次数" },
        { value: "tokens", label: "token" },
      ]}
    />
  );
}

function Empty() {
  return <p className="m-0 text-[13px] leading-5 text-t2">本月没有调用</p>;
}

// ── 6. 按模型：一条构成条（前三个加「其他」）和列表 ──

function Models({ groups }: { groups: UsageGroup[] }) {
  const [metric, setMetric] = useState<GroupMetric>("calls");
  const sorted = [...groups].sort((a, b) => groupValue(b, metric) - groupValue(a, metric));
  const total = sorted.reduce((s, g) => s + groupValue(g, metric), 0);
  const ranked = sorted.filter((g) => groupValue(g, metric) > 0);
  const head = ranked.slice(0, 3);
  const rest = ranked.slice(3).reduce((s, g) => s + groupValue(g, metric), 0);
  const parts = [
    ...head.map((g) => ({ key: g.key, value: groupValue(g, metric) })),
    ...(rest > 0 ? [{ key: "其他", value: rest }] : []),
  ];
  const step = (key: string) => {
    const i = parts.findIndex((p) => p.key === key);
    return i < 0 ? -1 : i;
  };
  return (
    <Card icon={<Cpu />} title="按模型" aside={<GroupToggle value={metric} onChange={setMetric} />}>
      {groups.length === 0 ? (
        <Empty />
      ) : (
        <>
          <div className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-fill">
            {total > 0 &&
              parts.map((p, i) => (
                <span
                  key={p.key}
                  className="h-full first:rounded-l-full last:rounded-r-full"
                  style={{ width: `${(p.value / total) * 100}%`, background: "var(--t1)", opacity: STEPS[i] }}
                />
              ))}
          </div>
          <ul className="m-0 mt-3 flex list-none flex-col gap-1 p-0 text-[13px] leading-5">
            {sorted.map((g) => {
              const i = step(g.key);
              return (
                <li key={g.key} className="grid grid-cols-[8px_minmax(0,1fr)_auto_40px] items-center gap-2">
                  {i >= 0 ? <Swatch i={i} /> : rest > 0 && groupValue(g, metric) > 0 ? <Swatch i={3} /> : <span />}
                  <span className="truncate">{g.label}</span>
                  <span className="num text-t2">{groupText(g, metric)}</span>
                  <span className="num text-right text-t2">
                    {groupValue(g, metric) > 0 ? percent(groupValue(g, metric), total) : "—"}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Card>
  );
}

// ── 3. 最近调用：新的在前，本月最多 20 条 ──

function Recent({ calls }: { calls: UsageCall[] }) {
  return (
    <Card icon={<History />} title="最近调用">
      {calls.length === 0 ? (
        <Empty />
      ) : (
        <div className="-mx-2 max-h-[400px] overflow-y-auto">
          <ul className="m-0 flex list-none flex-col p-0 text-[13px] leading-5">
            {calls.map((c, i) => (
              <li
                key={i}
                className="grid h-8 grid-cols-[84px_minmax(0,1fr)_minmax(0,0.8fr)_64px] items-center gap-2 rounded-md px-2 hover:bg-hover"
              >
                <span className="num text-xs text-t2">{when(c.at)}</span>
                <span className="truncate">{c.label}</span>
                <span className="truncate text-t2">{c.model}</span>
                <span className="num text-right text-xs text-t2">{c.tokens > 0 ? tokens(c.tokens) : "—"}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
