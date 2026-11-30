// 两栏之间的拖动条：贴在栏的一条边上，8px 宽的感应区，悬停或拖动时出一条 2px 的线。edge 是拖动条在栏的哪一边。
// 双击恢复默认宽度；聚焦后左右方向键每次 16px（Shift 一次 64px）。
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import { PANES, type Pane, useShell } from "@/app/shell-state";

// style：不贴在所在栏的边线上时自己给位置（验证台右栏会滚动，拖动条放在外层；助手浮窗是圆角裁切的，拖动条收进里面）
export function ResizeHandle({
  pane,
  edge,
  label,
  style,
}: {
  pane: Pane;
  edge: "left" | "right";
  label: string;
  style?: CSSProperties;
}) {
  const shell = useShell();
  const width = shell.widths[pane];
  const start = useRef<{ x: number; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  // 面板贴右边，往左拖是变宽
  const sign = edge === "right" ? 1 : -1;

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, width };
    setDragging(true);
    document.documentElement.dataset.resizing = "";
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    shell.setWidth(
      pane,
      start.current.width + sign * (e.clientX - start.current.x),
    );
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    shell.setWidth(
      pane,
      start.current.width + sign * (e.clientX - start.current.x),
      true,
    );
    start.current = null;
    setDragging(false);
    delete document.documentElement.dataset.resizing;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === "ArrowLeft") shell.setWidth(pane, width - sign * step, true);
    else if (e.key === "ArrowRight")
      shell.setWidth(pane, width + sign * step, true);
    else return;
    e.preventDefault();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={PANES[pane].min}
      aria-valuemax={PANES[pane].max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => shell.setWidth(pane, PANES[pane].initial, true)}
      onKeyDown={onKeyDown}
      className={cn(
        "no-drag group absolute inset-y-0 z-10 w-2 cursor-col-resize outline-none",
        !style && (edge === "right" ? "-right-1" : "-left-1"),
      )}
      style={style}
    >
      <span
        className={cn(
          "absolute inset-y-0 left-[3px] w-0.5 bg-fill-hover opacity-0 transition-opacity delay-100 duration-120 ease-ui group-hover:opacity-100 group-focus-visible:bg-t1 group-focus-visible:opacity-100",
          dragging && "opacity-100 delay-0",
        )}
      />
    </div>
  );
}
