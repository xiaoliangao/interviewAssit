// 不能撤销的操作（DESIGN.md「组件」不能撤销的删除）：点一下变成确认的字，4 秒内不再点就恢复；
// 再点一下才执行，执行中按钮不可用。下面那行后果说明由调用方按 onArmedChange 自己显示。
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

type Variant = "primary" | "secondary" | "text";

export function ConfirmButton({
  label,
  armedLabel,
  busyLabel,
  onConfirm,
  variant = "secondary",
  armedVariant = variant,
  disabled,
  onArmedChange,
  size,
}: {
  label: string;
  armedLabel: string;
  // 不给就在执行中继续显示 armedLabel
  busyLabel?: string;
  onConfirm: () => Promise<unknown>;
  variant?: Variant;
  armedVariant?: Variant;
  disabled?: boolean;
  onArmedChange?: (armed: boolean) => void;
  // 行内用 sm（28 高）
  size?: "default" | "sm";
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const arm = (next: boolean) => {
    setArmed(next);
    onArmedChange?.(next);
  };

  const click = async () => {
    if (!armed) {
      arm(true);
      timer.current = window.setTimeout(() => arm(false), 4000);
      return;
    }
    window.clearTimeout(timer.current);
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      arm(false);
    }
  };

  return (
    <Button
      variant={armed && !busy ? armedVariant : variant}
      size={size}
      disabled={disabled || busy}
      onClick={click}
    >
      {busy ? (busyLabel ?? armedLabel) : armed ? armedLabel : label}
    </Button>
  );
}
