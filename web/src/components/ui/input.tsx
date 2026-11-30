import * as React from "react";
import { cn } from "@/lib/utils";

// 输入框（DESIGN.md「组件」）：fill 底、无边框、圆角 8、高 32；聚焦是 2px 墨色外框。
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-md bg-fill px-2.5 text-sm leading-5 text-t1 outline-none transition-colors duration-120 ease-ui select-text placeholder:text-t2 hover:bg-fill-hover",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
        "disabled:pointer-events-none disabled:opacity-35 aria-invalid:outline-2 aria-invalid:outline-seal",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
