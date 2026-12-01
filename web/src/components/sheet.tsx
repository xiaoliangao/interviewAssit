// 弹出表单（DESIGN.md「弹出表单」）：压一层 scrim，520 宽、离顶 88、圆角 16；Esc 和点外面关。
import { Dialog } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Sheet({
  open,
  onOpenChange,
  title,
  children,
  actions,
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-scrim data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content
          aria-describedby={undefined}
          className={cn(
            "fixed top-22 left-1/2 z-40 max-h-[calc(100vh-112px)] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 overflow-y-auto rounded-2xl bg-raised p-6 text-t1 shadow-[0_24px_64px_var(--shade),0_0_0_var(--hair)_var(--edge)] outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
            className,
          )}
        >
          <Dialog.Title className="flex items-center gap-2 text-lg leading-6 font-semibold">{title}</Dialog.Title>
          {children}
          {actions && <div className="mt-6 flex justify-end gap-2">{actions}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
