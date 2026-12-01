// 助手的呼出按钮：一个卡通形象（小墨，一滴墨），浮在窗口一角，点一下打开助手浮窗，⌘J 也行。
// 平时轻轻浮动、偶尔眨眼；助手在干活时眼睛左右看、头上冒「…」；浮窗收着时来了新回答或新卡片，右上角出朱红点。
// 可以拖：松手贴到最近的左边或右边，位置记在本机，助手浮窗跟着开在同一边。
// 颜色全用 DESIGN.md 的变量：浅色时是黑墨滴白眼睛，深色时反过来。
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { useShell } from "@/app/shell-state";
import { cn } from "@/lib/utils";
import { events } from "@/mygo";

const SIZE = 64;
const MARGIN = 16;

export function Launcher() {
  const shell = useShell();
  const { busy, unread } = useAssistantActivity(shell.panelOpen);
  const drag = useRef<{
    dx: number;
    dy: number;
    x0: number;
    y0: number;
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const [dragAt, setDragAt] = useState<{ x: number; y: number }>();

  const parentRect = (el: HTMLElement) =>
    (el.offsetParent ?? document.body).getBoundingClientRect();

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const r = e.currentTarget.getBoundingClientRect();
    drag.current = {
      dx: e.clientX - r.left,
      dy: e.clientY - r.top,
      x0: e.clientX,
      y0: e.clientY,
      moved: false,
    };
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 4) return;
    d.moved = true;
    const p = parentRect(e.currentTarget);
    setDragAt({ x: e.clientX - p.left - d.dx, y: e.clientY - p.top - d.dy });
  };
  const onPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    // 拖过就不算点击；松手贴边
    suppressClick.current = true;
    const p = parentRect(e.currentTarget);
    const x = e.clientX - p.left - d.dx;
    const y = e.clientY - p.top - d.dy;
    const side = x + SIZE / 2 < p.width / 2 ? "left" : "right";
    const bottom = Math.round(
      Math.min(p.height - SIZE - MARGIN, Math.max(MARGIN, p.height - y - SIZE)),
    );
    shell.setLauncher({ side, bottom });
    setDragAt(undefined);
  };

  const style = dragAt
    ? { left: dragAt.x, top: dragAt.y }
    : {
        [shell.launcher.side]: MARGIN,
        bottom: `min(${shell.launcher.bottom}px, calc(100% - ${SIZE + MARGIN}px))`,
      };

  return (
    <button
      type="button"
      aria-label="打开助手"
      title="助手（⌘J）"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null;
        setDragAt(undefined);
      }}
      onClick={() => {
        if (suppressClick.current) {
          suppressClick.current = false;
          return;
        }
        shell.togglePanel();
      }}
      className={cn(
        "launcher no-drag group absolute z-30 grid size-16 touch-none place-items-center rounded-full outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
        dragAt
          ? "cursor-grabbing"
          : "transition-[left,right,bottom] duration-200 ease-ui",
        shell.panelOpen && "hidden",
      )}
      style={style}
    >
      <Mascot thinking={busy} />
      {busy && (
        <span className="absolute -top-1 right-0 flex h-5 items-center gap-0.5 rounded-full bg-raised px-1.5 shadow-[0_1px_3px_var(--shade),0_0_0_0.5px_var(--edge)]">
          {[0, 1, 2].map((i) => (
            <i
              key={i}
              className="mascot-dot size-1 rounded-full bg-t2"
              style={{ animationDelay: `${i * 160}ms` }}
            />
          ))}
        </span>
      )}
      {unread && !busy && (
        <span
          className="absolute top-1 right-1 size-3 rounded-full bg-seal ring-2 ring-bg"
          aria-label="有新回复"
        />
      )}
    </button>
  );
}

// 小墨：一滴墨，白眼睛、朱红腮红。浮动、眨眼、左右看都是 CSS 动画（index.css「助手的卡通形象」），减少动态效果时全停
export function Mascot({
  thinking,
  className,
}: {
  thinking?: boolean;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 64 64"
      className={cn("mascot size-16", className)}
      data-thinking={thinking || undefined}
      aria-hidden
    >
      <ellipse
        className="mascot-shadow"
        cx="32"
        cy="60.5"
        rx="13"
        ry="2.4"
        fill="var(--shade)"
      />
      <g className="mascot-body">
        <path
          d="M32 4.5C38.5 15 52 22.5 52 38.5a20 20 0 0 1-40 0C12 22.5 25.5 15 32 4.5Z"
          fill="var(--t1)"
        />
        {/* 墨滴上的一点高光 */}
        <ellipse
          cx="22.8"
          cy="28.5"
          rx="2.6"
          ry="5"
          transform="rotate(28 22.8 28.5)"
          fill="var(--on-ink)"
          opacity="0.2"
        />
        <g className="mascot-eyes">
          <ellipse cx="25.2" cy="38.5" rx="2.7" ry="3.4" fill="var(--on-ink)" />
          <ellipse cx="38.8" cy="38.5" rx="2.7" ry="3.4" fill="var(--on-ink)" />
          {/* 瞳孔偏上，看着人 */}
          <circle cx="25.7" cy="37.6" r="1.35" fill="var(--t1)" />
          <circle cx="39.3" cy="37.6" r="1.35" fill="var(--t1)" />
        </g>
        <ellipse
          cx="19.8"
          cy="45"
          rx="3.1"
          ry="1.8"
          fill="var(--seal)"
          opacity="0.65"
        />
        <ellipse
          cx="44.2"
          cy="45"
          rx="3.1"
          ry="1.8"
          fill="var(--seal)"
          opacity="0.65"
        />
        <path
          d="M29.2 45.4q2.8 2.8 5.6 0"
          fill="none"
          stroke="var(--on-ink)"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

// 助手有没有在干活、浮窗收着时有没有新东西。事件来自后端（先落库再推）
function useAssistantActivity(open: boolean) {
  const [active, setActive] = useState<ReadonlySet<number>>(new Set());
  const [unread, setUnread] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    if (open) setUnread(false);
  }, [open]);

  useEffect(() => {
    const offs: (() => void)[] = [];
    try {
      offs.push(
        events.agentStatus.on((c) =>
          setActive((prev) => {
            const next = new Set(prev);
            if (c.status === "active") next.add(c.id);
            else next.delete(c.id);
            return next;
          }),
        ),
      );
      offs.push(
        events.agentItem.on((item) => {
          const d = (item.details ?? {}) as {
            stream?: boolean;
            proposal_id?: number;
          };
          const answer = item.kind === "assistant" && !d.stream;
          if (!openRef.current && (answer || d.proposal_id)) setUnread(true);
        }),
      );
    } catch {
      // 普通浏览器里没有事件通道
    }
    return () => offs.forEach((off) => off());
  }, []);

  return { busy: active.size > 0, unread };
}
