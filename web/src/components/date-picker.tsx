// 选日期（原型 r5/components「选日期与小提示」，DESIGN.md「选日期」）：宽 280 的浮层，周一开头；
// 今天描边，选中墨色底，悬停和键盘所在的那天浅灰；方向键移动、PageUp / PageDown 翻月、回车选中、Esc 关闭。
// 只选日期时点一下就定；可清空的字段底下一行「清除」。值是 YYYY-MM-DD（本地时间），空串表示没选。
// 时间用 TimeField：两格「14 : 00」，和浮层里的时间一行同样式。
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Popover } from "radix-ui";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const weekdayNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function toValue(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parse(value: string): Date | undefined {
  const [y, m, d] = value.split("-").map(Number);
  if (!y || !m || !d) return undefined;
  return new Date(y, m - 1, d);
}

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function addDays(d: Date, n: number) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

// 这个月要显示的格子：从包含 1 号的那一周的周一开始，到包含月末的那一周的周日为止（5 或 6 行）
function monthCells(month: Date) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addDays(first, -((first.getDay() + 6) % 7));
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const end = addDays(last, 6 - ((last.getDay() + 6) % 7));
  const cells: Date[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) cells.push(d);
  return cells;
}

export function DateField({
  value,
  onChange,
  clearable,
  className,
  "aria-label": label,
  id,
  placeholder = "—",
}: {
  value: string;
  onChange: (value: string) => void;
  clearable?: boolean;
  className?: string;
  "aria-label"?: string;
  id?: string;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = parse(value);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          id={id}
          type="button"
          aria-label={label}
          className={cn(
            "flex h-8 min-w-0 items-center rounded-md bg-fill px-2.5 text-left text-sm leading-5 text-t1 outline-none transition-colors duration-120 ease-ui hover:bg-fill-hover",
            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
            open && "bg-fill-hover",
            className,
          )}
        >
          {selected ? (
            <span className="num truncate">
              {value}
              <span className="ml-2 text-t2">{weekdayNames[selected.getDay()]}</span>
            </span>
          ) : (
            <span className="text-t2">{placeholder}</span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={16}
          onOpenAutoFocus={(e) => e.preventDefault()} // 焦点交给日期格（Calendar 自己聚焦），方向键直接能用
          className="z-50 w-70 rounded-xl bg-raised p-3 text-t1 shadow-[0_8px_24px_var(--shade),0_0_0_var(--hair)_var(--edge)] outline-none"
        >
          <Calendar
            selected={selected}
            onPick={(d) => {
              onChange(toValue(d));
              setOpen(false);
            }}
          />
          {clearable && value && (
            <div className="mt-3 flex justify-end">
              <Button
                variant="text"
                onClick={() => {
                  onChange("");
                  setOpen(false);
                }}
              >
                清除
              </Button>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Calendar({ selected, onPick }: { selected?: Date; onPick: (d: Date) => void }) {
  const today = new Date();
  // 键盘所在的那天；打开时落在选中的那天（没选就是今天），月份跟着它走
  const [active, setActive] = useState(() => selected ?? today);
  const [month, setMonth] = useState(() => new Date(active.getFullYear(), active.getMonth(), 1));
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    grid.current?.focus();
  }, []);

  const move = (d: Date) => {
    setActive(d);
    if (d.getMonth() !== month.getMonth() || d.getFullYear() !== month.getFullYear()) {
      setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    }
  };
  const shiftMonth = (n: number) => {
    const next = new Date(month.getFullYear(), month.getMonth() + n, 1);
    setMonth(next);
    const day = Math.min(active.getDate(), new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate());
    setActive(new Date(next.getFullYear(), next.getMonth(), day));
  };
  const onKey = (e: KeyboardEvent) => {
    const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number | undefined>)[e.key];
    if (step !== undefined) move(addDays(active, step));
    else if (e.key === "PageUp") shiftMonth(-1);
    else if (e.key === "PageDown") shiftMonth(1);
    else if (e.key === "Enter" || e.key === " ") onPick(active);
    else return;
    e.preventDefault();
  };

  return (
    <div>
      <div className="flex h-8 items-center gap-0.5 pl-2">
        <span className="mr-auto font-semibold tabular-nums" aria-live="polite">
          {month.getFullYear()} 年 {month.getMonth() + 1} 月
        </span>
        <Button variant="icon" aria-label="上个月" onClick={() => shiftMonth(-1)}>
          <ChevronLeft className="size-4 stroke-[1.5]" />
        </Button>
        <Button variant="icon" aria-label="下个月" onClick={() => shiftMonth(1)}>
          <ChevronRight className="size-4 stroke-[1.5]" />
        </Button>
      </div>
      <div className="mt-1 grid grid-cols-7 text-center text-xs leading-7 text-t2" aria-hidden>
        {weekdays.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div
        ref={grid}
        role="grid"
        tabIndex={0}
        aria-label={`${month.getFullYear()} 年 ${month.getMonth() + 1} 月`}
        aria-activedescendant={`day-${toValue(active)}`}
        onKeyDown={onKey}
        className="group grid grid-cols-7 rounded-md text-center outline-none"
      >
        {monthCells(month).map((d) => {
          const outside = d.getMonth() !== month.getMonth();
          const isSelected = selected && sameDay(d, selected);
          const isToday = sameDay(d, today);
          const isActive = sameDay(d, active);
          return (
            <button
              key={toValue(d)}
              id={`day-${toValue(d)}`}
              type="button"
              role="gridcell"
              tabIndex={-1}
              aria-selected={!!isSelected}
              aria-current={isToday ? "date" : undefined}
              aria-label={`${d.getMonth() + 1} 月 ${d.getDate()} 日 ${weekdayNames[d.getDay()]}`}
              onClick={() => onPick(d)}
              onPointerEnter={() => setActive(d)}
              className="grid h-8.5 place-items-center outline-none"
            >
              <i
                className={cn(
                  "grid size-7.5 place-items-center rounded-full not-italic tabular-nums transition-colors duration-120 ease-ui",
                  outside && !isSelected && "text-t2 opacity-60",
                  isToday && !isSelected && "shadow-[inset_0_0_0_1px_var(--t1)]",
                  isActive && !isSelected && "bg-hover",
                  isSelected && "bg-t1 font-medium text-on-ink",
                  isActive && isSelected && "group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-t1",
                )}
              >
                {d.getDate()}
              </i>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// 时间：时、分两格，fill 底、等宽数字；只收数字，时满两位跳到分，上下方向键加减（分按 5），失焦时补零并限在范围内。
// 值是 HH:MM，空串表示没填。
export function TimeField({
  value,
  onChange,
  "aria-label": label,
}: {
  value: string;
  onChange: (value: string) => void;
  "aria-label"?: string;
}) {
  const [h0 = "", m0 = ""] = value ? value.split(":") : [];
  const [h, setH] = useState(h0);
  const [m, setM] = useState(m0);
  const minute = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setH(h0);
    setM(m0);
  }, [h0, m0]);

  const commit = (hh: string, mm: string) => {
    if (hh === "" && mm === "") return onChange("");
    const hour = Math.min(23, Math.max(0, Number(hh) || 0));
    const min = Math.min(59, Math.max(0, Number(mm) || 0));
    onChange(`${pad(hour)}:${pad(min)}`);
  };
  const cell =
    "num h-7 w-10 rounded-md bg-fill text-center font-mono text-[13px] leading-5 text-t1 outline-none transition-colors duration-120 ease-ui hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-t1";
  const arrows = (e: KeyboardEvent<HTMLInputElement>, which: "h" | "m") => {
    const delta = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const hour = Number(h) || 0;
    const min = Number(m) || 0;
    if (which === "h") commit(String((hour + delta + 24) % 24), m || "0");
    else commit(h || "0", String((min + delta * 5 + 60) % 60));
  };
  const digits = (s: string) => s.replace(/\D/g, "").slice(0, 2);

  return (
    <span
      role="group"
      aria-label={label}
      className="inline-flex items-center gap-1.5"
      // 焦点离开这两格才定值；在时、分之间跳不算
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) commit(h, m);
      }}
    >
      <input
        aria-label={label ? `${label}（时）` : "时"}
        inputMode="numeric"
        className={cell}
        value={h}
        placeholder="--"
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          const v = digits(e.target.value);
          setH(v);
          if (v.length === 2) minute.current?.focus();
        }}
        onKeyDown={(e) => arrows(e, "h")}
      />
      <span className="text-t2">:</span>
      <input
        ref={minute}
        aria-label={label ? `${label}（分）` : "分"}
        inputMode="numeric"
        className={cell}
        value={m}
        placeholder="--"
        onFocus={(e) => e.target.select()}
        onChange={(e) => setM(digits(e.target.value))}
        onKeyDown={(e) => arrows(e, "m")}
      />
    </span>
  );
}
