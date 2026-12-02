// 助手的呼出按钮：卡通形象 Xy（一朵八瓣的白云，两只黑眼睛），浮在窗口一角，点一下打开助手浮窗，⌘J 也行。
// 平时轻轻浮动、偶尔眨眼；助手在干活时眼睛左右看、头上冒「…」；浮窗收着时来了新回答或新卡片，右上角出朱红点。
// 可以拖：松手贴到最近的左边或右边，位置记在本机，助手浮窗跟着开在同一边。
// 颜色全用 DESIGN.md 的变量（--puff-*）：深浅色都是白云黑眼睛，浅色底上靠一圈淡轮廓线分开。
import { type PointerEvent, useEffect, useId, useRef, useState } from "react";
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
      title="Xy（⌘J）"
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
        <span className="absolute -top-1 right-0 flex h-5 items-center gap-0.5 rounded-full bg-raised px-1.5 shadow-[0_1px_3px_var(--shade),0_0_0_var(--hair)_var(--edge)]">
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

// Xy：八瓣白云（轮廓由 scripts/make-mascot.py path 算出，和 App 图标同一个），左上亮、右下渐灰，两只竖椭圆的黑眼睛。
// 浮动、眨眼、左右看都是 CSS 动画（index.css「助手的卡通形象」），减少动态效果时全停
const PUFF =
  "M24.04 12.29A9 9 0 0 1 39.96 12.29A9 9 0 0 1 51.21 23.54A9 9 0 0 1 51.21 39.46A9 9 0 0 1 39.96 50.71A9 9 0 0 1 24.04 50.71A9 9 0 0 1 12.79 39.46A9 9 0 0 1 12.79 23.54A9 9 0 0 1 24.04 12.29Z";

// 窗口不在最前面、或一分钟没有鼠标键盘滚动时，Xy 的待机动画停下（12-01 加，REL-08）：
// SVG 动画每帧都要重绘，一直播放时 App 空闲也占 3～4% CPU。一有操作或回到窗口就接着播，位置不跳。
function useResting() {
  const [resting, setResting] = useState(false);
  useEffect(() => {
    let timer = 0;
    let armed = 0;
    const rest = () => {
      window.clearTimeout(timer);
      setResting(true);
    };
    const wake = () => {
      if (document.hidden || !document.hasFocus()) return rest();
      setResting(false);
      // 鼠标一直在动时不用每次都重设计时器
      if (Date.now() - armed < 1000) return;
      armed = Date.now();
      window.clearTimeout(timer);
      timer = window.setTimeout(rest, 60_000);
    };
    const input = ["pointermove", "pointerdown", "keydown", "wheel"] as const;
    wake();
    for (const name of input) window.addEventListener(name, wake, { passive: true });
    window.addEventListener("focus", wake);
    window.addEventListener("blur", rest);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.clearTimeout(timer);
      for (const name of input) window.removeEventListener(name, wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("blur", rest);
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);
  return resting;
}

export function Mascot({
  thinking,
  className,
}: {
  thinking?: boolean;
  className?: string;
}) {
  const shade = `puff-${useId().replace(/:/g, "")}`;
  const resting = useResting();
  return (
    <svg
      viewBox="0 0 64 64"
      className={cn("mascot size-16", className)}
      data-thinking={thinking || undefined}
      data-resting={(resting && !thinking) || undefined}
      aria-hidden
    >
      <defs>
        <radialGradient id={shade} cx="0.35" cy="0.31" r="0.69">
          <stop offset="0.42" style={{ stopColor: "var(--puff-hi)" }} />
          <stop offset="1" style={{ stopColor: "var(--puff-lo)" }} />
        </radialGradient>
      </defs>
      <ellipse
        className="mascot-shadow"
        cx="32"
        cy="60"
        rx="15"
        ry="2.4"
        fill="var(--shade)"
      />
      <g className="mascot-body">
        <path
          d={PUFF}
          fill={`url(#${shade})`}
          stroke="var(--puff-line)"
          strokeWidth="0.6"
        />
        <g className="mascot-eyes">
          <ellipse cx="28.3" cy="27.5" rx="2" ry="2.9" fill="var(--puff-eye)" />
          <ellipse cx="36.7" cy="27.5" rx="2" ry="2.9" fill="var(--puff-eye)" />
        </g>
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
