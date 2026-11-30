// 字段表（DESIGN.md「组件」）：标签列 112、t2，值列正文，行距 12。
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function FieldTable({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <dl className={cn("grid grid-cols-[112px_1fr] gap-x-4 gap-y-3", className)}>
      {children}
    </dl>
  );
}

export function FieldRow({
  label,
  children,
}: {
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <dt className="text-t2">{label}</dt>
      <dd className="m-0">{children}</dd>
    </>
  );
}
