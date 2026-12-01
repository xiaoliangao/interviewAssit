// 开关（DESIGN.md「开关」）：36 × 20，关是 fill-hover 底，开是墨色底；滑块 16 圆。
import { cn } from "@/lib/utils";

export function Switch({
  checked,
  onChange,
  disabled,
  label,
  className,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-block h-5 w-9 flex-none rounded-[10px] outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1 disabled:opacity-35",
        checked ? "bg-t1" : "bg-fill-hover",
        className,
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 size-4 rounded-full bg-raised shadow-[0_1px_2px_var(--shade)] transition-[left] duration-120 ease-ui",
          checked ? "left-[18px]" : "left-0.5",
        )}
      />
    </button>
  );
}
