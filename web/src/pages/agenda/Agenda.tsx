// 日程看板（PRG-09～11、14，原型 r12/agenda）：按周看，也能切到按月；右边是选中那一项的详情。
// 列出网申截止、笔试测评、面试、Offer 答复截止和自己加的事项；每项能打开来源，面试和带时段的笔试可单独关掉护盾。
// 数据来自 Agenda（internal/progress）。时间都是 Unix 毫秒。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useShell } from "@/app/shell-state";
import { ConfirmButton } from "@/components/confirm-button";
import { DateField, TimeField } from "@/components/date-picker";
import { Page } from "@/components/layout";
import { Segmented } from "@/components/segmented";
import { Sheet } from "@/components/sheet";
import { Switch } from "@/components/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Agenda as agendaApi,
  type AgendaItem,
  Interviews,
  Jobs,
  type MessageSource,
} from "@/mygo";
import { message } from "@/pages/profile/catalog";
import {
  addDays,
  type CalItem,
  hm,
  MonthGrid,
  startOfDay,
  startOfWeek,
  WeekGrid,
} from "./calendar";

type View = "week" | "month";

const tables = ["agenda_items", "settings", "jobs", "applications", "interviews"];

const kindName: Record<string, string> = {
  deadline: "网申截止",
  assessment: "笔试测评",
  interview: "面试",
  offer_reply: "Offer 答复",
  custom: "日程",
};

// 来源那一行：哪个渠道 · 什么消息
const noticeName: Record<string, string> = {
  deadline: "网申截止",
  assessment: "笔试测评通知",
  interview: "面试邀请",
  offer_reply: "录用通知",
};

const weekdayNames = ["日", "一", "二", "三", "四", "五", "六"];

export const reminders = [
  { value: 0, label: "不提醒" },
  { value: 900, label: "提前 15 分钟" },
  { value: 1800, label: "提前 30 分钟" },
  { value: 3600, label: "提前 1 小时" },
  { value: 86400, label: "提前 1 天" },
];

export function remindLabel(seconds: number) {
  const hit = reminders.find((r) => r.value === seconds);
  if (hit) return hit.label;
  if (seconds % 86400 === 0) return `提前 ${seconds / 86400} 天`;
  if (seconds % 3600 === 0) return `提前 ${seconds / 3600} 小时`;
  return `提前 ${Math.round(seconds / 60)} 分钟`;
}

// 切换周、月时停在哪（12-01 改）：周切月，这一周含今天就到今天所在的月，否则到周四所在的月（这一周大半天数所在的月）；
// 月切周，这个月含今天就到本周，否则到 1 号所在的那一周。原来按周一定月份，跨月的一周切过去今天不在里面
function switchAnchor(a: Date, to: View) {
  const today = new Date();
  if (to === "month") {
    const week = startOfWeek(a);
    const inWeek = today >= week && today < addDays(week, 7);
    return startOfMonth(inWeek ? today : addDays(week, 3));
  }
  const month = startOfMonth(a);
  const inMonth = today.getFullYear() === month.getFullYear() && today.getMonth() === month.getMonth();
  return startOfWeek(inMonth ? today : month);
}

function startOfMonth(t: Date) {
  return new Date(t.getFullYear(), t.getMonth(), 1);
}

function weekTitle(week: Date) {
  const end = addDays(week, 6);
  const head = `${week.getFullYear()} 年 ${week.getMonth() + 1} 月 ${week.getDate()} 日`;
  if (end.getFullYear() !== week.getFullYear())
    return `${head} – ${end.getFullYear()} 年 ${end.getMonth() + 1} 月 ${end.getDate()} 日`;
  if (end.getMonth() !== week.getMonth()) return `${head} – ${end.getMonth() + 1} 月 ${end.getDate()} 日`;
  return `${head} – ${end.getDate()} 日`;
}

// 「12 月 8 日 周二 · 14:00–15:00」；全天的写「全天」，只有一个时刻的只写那个时刻
export function dateLine(starts: number, ends?: number, allDay?: boolean) {
  const d = new Date(starts);
  const day = `${d.getMonth() + 1} 月 ${d.getDate()} 日 周${weekdayNames[d.getDay()]}`;
  if (allDay) return `${day} · 全天`;
  return `${day} · ${hm(starts)}${ends && ends > starts ? `–${hm(ends)}` : ""}`;
}

function isAllDay(it: AgendaItem) {
  return !!it.all_day || it.kind === "deadline" || it.kind === "offer_reply";
}

function toCal(it: AgendaItem): CalItem {
  const [head, ...rest] = it.title.split(" · ");
  const allDay = isAllDay(it);
  return {
    key: String(it.id),
    start: it.starts_at,
    end: it.ends_at,
    allDay,
    label: head || it.title,
    sub: allDay ? kindName[it.kind] : rest.join(" · ") || undefined,
    tone: it.kind === "interview" ? "ink" : it.kind === "assessment" ? "gray" : "outline",
    seal: it.kind === "offer_reply" && !it.done_at,
  };
}

// 日期（YYYY-MM-DD）和时间（HH:MM）字段的值与 Unix 毫秒互转（本地时间）
export function dateInput(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function fromInputs(date: string, time: string) {
  const [y, m, d] = date.split("-").map(Number);
  const [h, min] = (time || "00:00").split(":").map(Number);
  if (!y || !m || !d) return NaN;
  return new Date(y, m - 1, d, h ?? 0, min ?? 0).getTime();
}

export function Agenda() {
  const shell = useShell();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<View>("week");
  const [anchor, setAnchor] = useState(() => startOfWeek(new Date()));
  const [adding, setAdding] = useState(false);
  const selectedID = Number(params.get("item")) || undefined;

  const start = view === "week" ? startOfWeek(anchor) : startOfMonth(anchor);
  const range = useQuery({
    queryKey: ["agenda", view, start.getTime()],
    // 月视图的格子从当月第一周的周一排到最后一周的周日：首尾几天属于上、下月，三个月一起取，按 id 去重
    queryFn: async () => {
      if (view === "week") return agendaApi.week(start.getTime());
      const months = await Promise.all(
        [-1, 0, 1].map((d) => agendaApi.month(new Date(start.getFullYear(), start.getMonth() + d, 1).getTime())),
      );
      const seen = new Set<number>();
      return {
        ...months[1]!,
        items: months.flatMap((m) => m.items).filter((i) => !seen.has(i.id) && (seen.add(i.id), true)),
      };
    },
    meta: { tables },
  });
  const items = range.data?.items ?? [];

  // 从通知或别的页面带着 ?item= 进来：跳到那一项所在的周
  const linked = useQuery({
    queryKey: ["agenda", "item", selectedID],
    queryFn: () => agendaApi.get(selectedID!),
    enabled: !!selectedID,
    meta: { tables },
  });
  const [jumped, setJumped] = useState<number>();
  useEffect(() => {
    const it = linked.data;
    if (!it || jumped === it.id) return;
    setJumped(it.id);
    if (!items.some((x) => x.id === it.id))
      setAnchor(view === "week" ? startOfWeek(new Date(it.starts_at)) : startOfMonth(new Date(it.starts_at)));
  }, [linked.data, jumped, items, view]);

  const cal = useMemo(() => items.map(toCal), [items]);
  const selected = items.find((x) => x.id === selectedID) ?? (selectedID ? linked.data : undefined);
  const select = (key?: string) => setParams(key ? { item: key } : {}, { replace: true });

  const step = (n: number) =>
    setAnchor((a) =>
      view === "week" ? addDays(startOfWeek(a), 7 * n) : new Date(a.getFullYear(), a.getMonth() + n, 1),
    );
  const unit = view === "week" ? "周" : "月";
  const title = view === "week" ? weekTitle(start) : `${start.getFullYear()} 年 ${start.getMonth() + 1} 月`;

  const single = shell.layout === "single";
  const showCalendar = !single || !selected;

  return (
    <Page
      toolbar={
        <div className="no-drag flex min-w-0 flex-1 items-center gap-2">
          {single && selected ? (
            <Button variant="text" className="gap-0.5 pl-2" onClick={() => select()}>
              <ChevronLeft className="size-[18px] stroke-[1.5]" />
              返回
            </Button>
          ) : (
            <>
              <Segmented
                value={view}
                options={[
                  { value: "week", label: "周" },
                  { value: "month", label: "月" },
                ]}
                onChange={(v) => {
                  setView(v);
                  setAnchor((a) => switchAnchor(a, v));
                }}
              />
              <Button variant="icon" aria-label={`上一${unit}`} onClick={() => step(-1)}>
                <ChevronLeft />
              </Button>
              <Button variant="icon" aria-label={`下一${unit}`} onClick={() => step(1)}>
                <ChevronRight />
              </Button>
              <span className="mx-1 truncate font-semibold tabular-nums">{title}</span>
              <Button
                variant="text"
                onClick={() => setAnchor(view === "week" ? startOfWeek(new Date()) : startOfMonth(new Date()))}
              >
                今天
              </Button>
              <Button className="ml-auto" onClick={() => setAdding(true)}>
                <Plus />
                添加
              </Button>
            </>
          )}
        </div>
      }
    >
      <div className={single ? "flex h-full min-h-0" : "grid h-full min-h-0 grid-cols-[minmax(0,1fr)_288px]"}>
        {showCalendar &&
          (view === "week" ? (
            <WeekGrid week={start} items={cal} selected={selected ? String(selected.id) : undefined} onSelect={select} />
          ) : (
            <MonthGrid month={start} items={cal} selected={selected ? String(selected.id) : undefined} onSelect={select} />
          ))}
        {(!single || selected) && (
          <aside className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-6 pt-2 pb-24 shadow-[inset_var(--hair)_0_0_var(--edge)]">
            {range.error && <p className="m-0 text-t2">{message(range.error)}</p>}
            {selected && (
              <Detail
                key={`${selected.id}:${selected.updated_at}`}
                item={selected}
                onDeleted={() => select()}
                onBrief={(appID) => navigate(`/interviews/brief/${appID}`)}
              />
            )}
          </aside>
        )}
      </div>
      <AddSheet
        open={adding}
        onOpenChange={setAdding}
        initial={selected ? startOfDay(new Date(selected.starts_at)) : startOfDay(new Date())}
        onAdded={(id, at) => {
          setAnchor(view === "week" ? startOfWeek(new Date(at)) : startOfMonth(new Date(at)));
          select(String(id));
        }}
      />
    </Page>
  );
}

function Detail({
  item,
  onDeleted,
  onBrief,
}: {
  item: AgendaItem;
  onDeleted: () => void;
  onBrief: (applicationID: number) => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [moving, setMoving] = useState(false);
  const [source, setSource] = useState<MessageSource>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const job = useQuery({
    queryKey: ["jobs", "detail", item.job_id],
    queryFn: () => Jobs.get(item.job_id!),
    enabled: !!item.job_id,
    meta: { tables: ["jobs"] },
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["agenda"] });

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const src = item.source;
  const fromJob = src?.kind === "job";
  const openSource = async () => {
    if (!src) return;
    if ((src.kind === "email" || src.kind === "chat") && src.message_id) {
      try {
        setSource(await agendaApi.message(src.message_id));
      } catch (e) {
        setError(message(e));
      }
    } else if (src.kind === "card" && src.proposal_id) navigate(`/inbox/${src.proposal_id}`);
    else if (src.kind === "job" && (src.job_id ?? item.job_id)) navigate(`/jobs/${src.job_id ?? item.job_id}`);
  };
  const sourceText =
    src?.kind === "email"
      ? ["邮件", noticeName[item.kind]]
      : src?.kind === "chat"
        ? ["BOSS 聊天", noticeName[item.kind]]
        : src?.kind === "card"
          ? ["待处理卡片"]
          : src?.kind === "job"
            ? ["岗位详情"]
            : undefined;

  const jobLine = job.data ? [job.data.title, job.data.city].filter(Boolean).join(" · ") : "";
  const allDay = isAllDay(item);
  const timed = item.kind === "interview" || item.kind === "assessment";

  return (
    <>
      <h1 className="m-0 text-lg leading-6 font-semibold">{item.title}</h1>
      <div className="mt-1 text-t2 tabular-nums">
        {dateLine(item.starts_at, item.ends_at, item.all_day)}
        {item.done_at ? " · 已完成" : ""}
      </div>
      <div className="mt-7 grid grid-cols-[64px_minmax(0,1fr)] items-center gap-3">
        {item.job_id && (
          <>
            <span className="text-t2">{item.application_id ? "投递" : "岗位"}</span>
            <button
              type="button"
              className="flex min-w-0 items-center gap-0.5 rounded text-left outline-none focus-visible:outline-2 focus-visible:outline-t1"
              onClick={() =>
                navigate(item.application_id ? `/applications/${item.application_id}` : `/jobs/${item.job_id}`)
              }
            >
              <span className="truncate">{jobLine}</span>
              <ArrowUpRight className="size-4 flex-none stroke-[1.5] text-t2" />
            </button>
          </>
        )}
        <span className="text-t2">提醒</span>
        <span>{remindLabel(item.remind_before_s)}</span>
        {item.shield_allowed && (
          <>
            <span className="text-t2">面试护盾</span>
            <span>
              <Switch
                label="面试护盾"
                checked={item.shield_enabled}
                disabled={busy}
                onChange={(on) => void run(() => agendaApi.setShield(item.id, on))}
              />
            </span>
          </>
        )}
        {sourceText && (
          <>
            <span className="text-t2">来源</span>
            <button
              type="button"
              className="flex min-w-0 items-center gap-0.5 rounded text-left outline-none focus-visible:outline-2 focus-visible:outline-t1"
              onClick={() => void openSource()}
            >
              <span className="truncate">{sourceText.filter(Boolean).join(" · ")}</span>
              <ArrowUpRight className="size-4 flex-none stroke-[1.5] text-t2" />
            </button>
          </>
        )}
      </div>
      {error && <p className="mt-4 mb-0 text-seal">{error}</p>}
      <div className="mt-auto flex flex-col gap-2 pt-8">
        {item.kind === "interview" && item.application_id && (
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await Interviews.enqueueBrief(item.application_id!, item.interview_id ?? null);
                onBrief(item.application_id!);
              })
            }
          >
            生成备面简报
          </Button>
        )}
        {!fromJob && (
          <Button disabled={busy} onClick={() => setMoving(true)}>
            改时间
          </Button>
        )}
        {!timed && (
          <Button
            variant="text"
            disabled={busy}
            onClick={() => void run(() => agendaApi.setDone(item.id, !item.done_at))}
          >
            {item.done_at ? "恢复为未完成" : "标记为已完成"}
          </Button>
        )}
        {item.kind === "custom" && (
          <ConfirmButton
            label="删除"
            armedLabel="确认删除"
            variant="text"
            onConfirm={async () => {
              await agendaApi.delete(item.id);
              await refresh();
              onDeleted();
            }}
          />
        )}
      </div>
      <MoveSheet item={item} allDay={allDay} open={moving} onOpenChange={setMoving} onMoved={refresh} />
      <SourceSheet source={source} onClose={() => setSource(undefined)} />
    </>
  );
}

const field = "h-8";

function SheetLabel({ children }: { children: string }) {
  return <span className="leading-8 text-t2">{children}</span>;
}

function TimeRange({
  date,
  from,
  to,
  allDay,
  onDate,
  onFrom,
  onTo,
}: {
  date: string;
  from: string;
  to: string;
  allDay: boolean;
  onDate: (v: string) => void;
  onFrom: (v: string) => void;
  onTo: (v: string) => void;
}) {
  return (
    <>
      <SheetLabel>日期</SheetLabel>
      <DateField className="w-44" aria-label="日期" value={date} onChange={onDate} />
      {!allDay && (
        <>
          <SheetLabel>时间</SheetLabel>
          <span className="flex items-center gap-2">
            <TimeField aria-label="开始" value={from} onChange={onFrom} />
            <span className="text-t2">–</span>
            <TimeField aria-label="结束" value={to} onChange={onTo} />
          </span>
        </>
      )}
    </>
  );
}

function AddSheet({
  open,
  onOpenChange,
  initial,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: Date;
  onAdded: (id: number, at: number) => void;
}) {
  const client = useQueryClient();
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [from, setFrom] = useState("10:00");
  const [to, setTo] = useState("11:00");
  const [allDay, setAllDay] = useState(false);
  const [remind, setRemind] = useState(3600);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setDate(dateInput(initial.getTime()));
    setFrom("10:00");
    setTo("11:00");
    setAllDay(false);
    setRemind(3600);
    setError(undefined);
    // 打开时按当时选中的那天预填，之后不跟着变
  }, [open]);

  const starts = fromInputs(date, allDay ? "00:00" : from);
  const ends = allDay || !to ? undefined : fromInputs(date, to);
  const valid = title.trim() !== "" && !Number.isNaN(starts) && (ends === undefined || ends > starts);

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const id = await agendaApi.add({
        title: title.trim(),
        starts_at: starts,
        ends_at: ends,
        all_day: allDay || undefined,
        remind_before_s: remind,
      });
      await client.invalidateQueries({ queryKey: ["agenda"] });
      onOpenChange(false);
      onAdded(id, starts);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="添加日程"
      actions={
        <>
          <Button variant="text" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => void submit()}>
            {busy ? "添加中" : "添加"}
          </Button>
        </>
      }
    >
      <form
        className="mt-6 grid grid-cols-[56px_1fr] items-center gap-x-3 gap-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !busy) void submit();
        }}
      >
        <SheetLabel>标题</SheetLabel>
        <Input className={field} aria-label="标题" value={title} onChange={(e) => setTitle(e.target.value)} />
        <SheetLabel>全天</SheetLabel>
        <span>
          <Switch label="全天" checked={allDay} onChange={setAllDay} />
        </span>
        <TimeRange date={date} from={from} to={to} allDay={allDay} onDate={setDate} onFrom={setFrom} onTo={setTo} />
        <SheetLabel>提醒</SheetLabel>
        <Select value={String(remind)} onValueChange={(v) => setRemind(Number(v))}>
          <SelectTrigger className="w-44" aria-label="提醒">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {reminders.map((r) => (
              <SelectItem key={r.value} value={String(r.value)}>
                {r.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {error && <span className="col-start-2 text-seal">{error}</span>}
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}

function MoveSheet({
  item,
  allDay,
  open,
  onOpenChange,
  onMoved,
}: {
  item: AgendaItem;
  allDay: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMoved: () => Promise<unknown>;
}) {
  const [date, setDate] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    setDate(dateInput(item.starts_at));
    setFrom(hm(item.starts_at));
    setTo(item.ends_at ? hm(item.ends_at) : "");
    setError(undefined);
  }, [open, item]);

  const starts = fromInputs(date, allDay ? hm(item.starts_at) : from);
  const ends = allDay || !to ? null : fromInputs(date, to);
  const valid = !Number.isNaN(starts) && (ends === null || ends > starts);

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await agendaApi.move(item.id, starts, ends);
      await onMoved();
      onOpenChange(false);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="改时间"
      actions={
        <>
          <Button variant="text" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => void submit()}>
            {busy ? "保存中" : "保存"}
          </Button>
        </>
      }
    >
      <div className="mt-1 text-t2">{item.title}</div>
      <div className="mt-6 grid grid-cols-[56px_1fr] items-center gap-x-3 gap-y-4">
        <TimeRange date={date} from={from} to={to} allDay={allDay} onDate={setDate} onFrom={setFrom} onTo={setTo} />
        {error && <span className="col-start-2 text-seal">{error}</span>}
      </div>
    </Sheet>
  );
}

// 邮件、聊天原文：只在本机显示
export function SourceSheet({ source, onClose }: { source?: MessageSource; onClose: () => void }) {
  const d = source ? new Date(source.received_at) : undefined;
  return (
    <Sheet
      open={!!source}
      onOpenChange={(v) => !v && onClose()}
      title={source?.subject || (source?.channel === "boss" ? "聊天原文" : "邮件原文")}
      className="w-[min(560px,calc(100vw-32px))]"
      actions={
        <Button variant="primary" onClick={onClose}>
          关闭
        </Button>
      }
    >
      {source && d && (
        <>
          <div className="mt-1 text-t2 tabular-nums">
            {[source.sender, `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, "0")} ${hm(source.received_at)}`, "只在本机"]
              .filter(Boolean)
              .join(" · ")}
          </div>
          <div className="mt-5 max-h-[50vh] overflow-y-auto rounded-xl bg-fill px-4 py-3 whitespace-pre-wrap select-text">
            {source.body}
          </div>
        </>
      )}
    </Sheet>
  );
}
