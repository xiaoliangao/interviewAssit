// 日程看板的周视图和月视图（原型 r12/agenda）。只管排版：时段块按开始和结束时间定位，全天的放顶上一行。
// 颜色只用墨色和灰：面试实心墨块，笔试测评浅灰块，模拟和自己加的白底描边；要你决定的（Offer 答复）带朱红点。
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export type Tone = "ink" | "gray" | "outline";

export type CalItem = {
  key: string;
  start: number; // Unix 毫秒
  end?: number;
  allDay: boolean;
  label: string; // 公司或标题
  sub?: string; // 「一面」「笔试」「网申截止」
  tone: Tone;
  seal?: boolean;
  star?: boolean;
};

const HOUR = 48; // 一小时的高度，和原型一致
const FIRST = 7; // 从 07:00 画起
const LAST = 24;
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];

export function startOfDay(t: Date) {
  return new Date(t.getFullYear(), t.getMonth(), t.getDate());
}

export function addDays(t: Date, n: number) {
  return new Date(t.getFullYear(), t.getMonth(), t.getDate() + n);
}

// 周一开头
export function startOfWeek(t: Date) {
  const d = startOfDay(t);
  return addDays(d, -((d.getDay() + 6) % 7));
}

export function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function hm(ms: number) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export function WeekGrid({
  week,
  items,
  selected,
  onSelect,
}: {
  week: Date; // 周一
  items: CalItem[];
  selected?: string;
  onSelect: (key: string) => void;
}) {
  const now = useNow();
  const scroller = useRef<HTMLDivElement>(null);
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const today = new Date(now);

  // 打开时滚到 08:30 附近
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = HOUR * 1.5;
  }, []);

  const inDay = (d: Date) => (it: CalItem) => sameDay(new Date(it.start), d);
  const allDay = items.filter((it) => it.allDay);
  const timed = items.filter((it) => !it.allDay);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col pr-0 pl-2">
      <div className="grid flex-none grid-cols-[44px_repeat(7,minmax(0,1fr))]">
        <span />
        {days.map((d, i) => {
          const on = sameDay(d, today);
          return (
            <span key={i} className="flex h-11 items-center justify-center gap-1.5 text-t2">
              {weekdays[i]}
              <b
                className={cn(
                  "grid size-6 place-items-center rounded-full font-medium tabular-nums",
                  on ? "bg-t1 text-on-ink" : "text-t1",
                )}
              >
                {d.getDate()}
              </b>
            </span>
          );
        })}
        <span className="flex items-center text-xs leading-4 text-t2 shadow-[inset_0_var(--hair)_0_var(--edge),inset_0_calc(var(--hair)*-1)_0_var(--edge)]">
          全天
        </span>
        {days.map((d, i) => (
          <div
            key={i}
            className="flex min-h-14 min-w-0 flex-col gap-1 px-[3px] py-1.5 shadow-[inset_0_var(--hair)_0_var(--edge),inset_0_calc(var(--hair)*-1)_0_var(--edge)]"
          >
            {allDay.filter(inDay(d)).map((it) => (
              <button
                key={it.key}
                type="button"
                onClick={() => onSelect(it.key)}
                className={cn(
                  "flex min-w-0 items-center gap-1 overflow-hidden rounded px-1.5 py-0.5 text-left text-xs leading-4 whitespace-nowrap shadow-[inset_0_0_0_var(--hair)_var(--edge)] outline-none focus-visible:outline-2 focus-visible:outline-t1",
                  selected === it.key && "shadow-[0_0_0_1.5px_var(--t1)]",
                )}
              >
                {it.seal && <span className="size-1.5 flex-none rounded-full bg-seal" />}
                {it.sub && <span className="flex-none text-t2">{it.sub}</span>}
                <span className="truncate">{it.label}</span>
                {it.star && <span className="flex-none text-[10px]">★</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto pb-4">
        <div
          className="relative grid grid-cols-[44px_repeat(7,minmax(0,1fr))]"
          style={{ height: (LAST - FIRST) * HOUR }}
        >
          <div className="relative">
            {Array.from({ length: LAST - FIRST }, (_, i) => FIRST + i)
              .filter((h) => h > FIRST && h % 2 === 1)
              .map((h) => (
                <span
                  key={h}
                  className="absolute right-2 -translate-y-[7px] font-mono text-[11px] leading-[14px] text-t2"
                  style={{ top: (h - FIRST) * HOUR }}
                >
                  {String(h).padStart(2, "0")}:00
                </span>
              ))}
          </div>
          {days.map((d, i) => {
            const on = sameDay(d, today);
            const base = new Date(d.getFullYear(), d.getMonth(), d.getDate(), FIRST).getTime();
            return (
              <div
                key={i}
                className={cn("relative shadow-[inset_var(--hair)_0_0_var(--edge)]", on && "bg-hover")}
                style={{
                  backgroundImage: `repeating-linear-gradient(to bottom, var(--edge) 0, var(--edge) var(--hair), transparent var(--hair), transparent ${HOUR}px)`,
                }}
              >
                {on && now >= base && (
                  <div
                    className="absolute right-0 -left-[3px] h-px bg-t1 before:absolute before:-top-[3px] before:left-0 before:size-[7px] before:rounded-full before:bg-t1"
                    style={{ top: ((now - base) / 3_600_000) * HOUR }}
                  />
                )}
                {timed.filter(inDay(d)).map((it) => {
                  const top = Math.max(0, ((it.start - base) / 3_600_000) * HOUR);
                  const end = it.end && it.end > it.start ? it.end : it.start + 30 * 60_000;
                  const height = Math.max(20, ((end - it.start) / 3_600_000) * HOUR - 4);
                  return (
                    <button
                      key={it.key}
                      type="button"
                      onClick={() => onSelect(it.key)}
                      className={cn(
                        "absolute right-[3px] left-[3px] overflow-hidden rounded-md px-1.5 py-[3px] text-left text-xs leading-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-t1",
                        it.tone === "ink" && "bg-t1 text-on-ink",
                        it.tone === "gray" && "bg-fill-hover text-t1",
                        it.tone === "outline" && "bg-raised text-t1 shadow-[inset_0_0_0_1px_var(--edge)]",
                        selected === it.key && "ring-2 ring-t1 ring-offset-2 ring-offset-bg",
                      )}
                      style={{ top, height }}
                    >
                      <div className="truncate font-medium">{it.label}</div>
                      {height >= 36 && (
                        <div className="truncate font-mono text-[11px] opacity-75">
                          {it.sub ? `${it.sub} ` : ""}
                          {hm(it.start)}
                          {it.end && it.tone === "outline" ? `–${hm(it.end)}` : ""}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function MonthGrid({
  month,
  items,
  selected,
  onSelect,
}: {
  month: Date; // 这个月的 1 号
  items: CalItem[];
  selected?: string;
  onSelect: (key: string) => void;
}) {
  const now = useNow();
  const first = startOfWeek(month);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const today = new Date(now);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col px-2 pb-4">
      <div className="grid flex-none grid-cols-7">
        {weekdays.map((w) => (
          <span key={w} className="flex h-9 items-center justify-center text-t2">
            {w}
          </span>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6 shadow-[inset_0_var(--hair)_0_var(--edge)]">
        {cells.map((d, i) => {
          const inMonth = d.getMonth() === month.getMonth();
          const on = sameDay(d, today);
          const list = items
            .filter((it) => sameDay(new Date(it.start), d))
            .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
          return (
            <div
              key={i}
              className="flex min-h-0 min-w-0 flex-col gap-0.5 overflow-hidden px-1 pt-1 pb-1 shadow-[inset_var(--hair)_0_0_var(--edge),inset_0_calc(var(--hair)*-1)_0_var(--edge)]"
            >
              <span
                className={cn(
                  "mb-0.5 grid size-6 flex-none place-items-center self-end rounded-full text-xs tabular-nums",
                  on ? "bg-t1 font-medium text-on-ink" : inMonth ? "text-t1" : "text-t2",
                )}
              >
                {d.getDate()}
              </span>
              {list.slice(0, 3).map((it) => (
                <button
                  key={it.key}
                  type="button"
                  onClick={() => onSelect(it.key)}
                  className={cn(
                    "flex min-w-0 flex-none items-center gap-1 overflow-hidden rounded px-1 text-left text-xs leading-[18px] whitespace-nowrap outline-none focus-visible:outline-2 focus-visible:outline-t1",
                    selected === it.key ? "bg-sel" : "hover:bg-hover",
                  )}
                >
                  <span
                    className={cn(
                      "size-1.5 flex-none rounded-full",
                      it.seal ? "bg-seal" : it.tone === "ink" ? "bg-t1" : "bg-t2",
                    )}
                  />
                  {!it.allDay && <span className="flex-none font-mono text-[11px] text-t2">{hm(it.start)}</span>}
                  <span className="truncate">{it.label}</span>
                </button>
              ))}
              {list.length > 3 && <span className="px-1 text-xs text-t2">还有 {list.length - 3} 项</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
