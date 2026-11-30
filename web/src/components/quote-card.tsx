// 原话块（DESIGN.md「组件」）：fill 底、圆角 12、上下 12 左右 16；原话正文，下面一行 12 / 16 t2，左边出处、右边等宽时间。
import type { ReactNode } from "react";

export function QuoteCard({
  children,
  source,
  time,
}: {
  children: ReactNode;
  source: ReactNode;
  time: ReactNode;
}) {
  return (
    <div className="rounded-xl bg-fill px-4 py-3">
      <p className="m-0">{children}</p>
      <div className="mt-2 flex justify-between text-xs leading-4 text-t2">
        <span>{source}</span>
        <span className="num">{time}</span>
      </div>
    </div>
  );
}
