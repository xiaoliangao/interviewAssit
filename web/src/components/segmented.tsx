// 分段控件（DESIGN.md「组件」）：底是 fill，选中块 raised + 细线描边（--hair） + 一层投影，块圆角 6。
import { cn } from "@/lib/utils";

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
}: {
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      className={cn("inline-flex gap-0.5 rounded-lg bg-fill p-0.5", className)}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              "h-7 rounded-md px-3 outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
              on
                ? "bg-raised font-medium text-t1 shadow-[0_0_0_var(--hair)_var(--edge),0_1px_2px_var(--shade)]"
                : "text-t2 hover:text-t1 disabled:opacity-40 disabled:hover:text-t2",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
