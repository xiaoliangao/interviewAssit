import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { Slot } from "radix-ui";

// 四种按钮和状态见 DESIGN.md「组件」：悬停 120ms，按下缩到 97%，聚焦 2px 描边外移 2px，不可用 35% 透明。
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1 rounded-md font-medium whitespace-nowrap outline-none transition-[background-color,color,transform,opacity] duration-120 ease-ui active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1 disabled:pointer-events-none disabled:opacity-35 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[18px] [&_svg]:stroke-[1.5]",
  {
    variants: {
      variant: {
        primary: "bg-t1 text-on-ink hover:bg-ink-press",
        secondary: "bg-fill text-t1 hover:bg-fill-hover",
        text: "bg-transparent text-t2 hover:bg-hover hover:text-t1",
        icon: "bg-transparent text-t2 hover:bg-hover hover:text-t1",
      },
      size: {
        default: "h-8 px-4",
        sm: "h-7 px-2",
        icon: "size-8",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "secondary",
  size = variant === "icon" ? "icon" : "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
