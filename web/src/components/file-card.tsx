// 附件卡片（DESIGN.md「窗口」复制模式）：PDF 方块 44 + 标题 + 一行小字。
// 其余属性（draggable、onClick、onDragStart……）原样给到外层，children 排在最右（比如拖动把手）。
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function FileCard({
  title,
  meta,
  children,
  className,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  title: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-xl bg-raised p-3 shadow-[0_0_0_var(--hair)_var(--edge)]",
        className,
      )}
      {...props}
    >
      <span className="num grid size-11 flex-none place-items-center rounded-lg bg-fill text-[10px] text-t2">
        PDF
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{title}</span>
        {meta != null && <span className="block text-xs text-t2">{meta}</span>}
      </span>
      {children}
    </div>
  );
}
