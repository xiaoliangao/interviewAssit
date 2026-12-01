// 3 分钟速记（原型 r10/recap，INT-17）：真实面试的护盾关闭时弹出。三项都是文字，可以跳过；
// 被问到的问题一行一题。存进这场面试，复盘、面经归纳和下一轮备面都读。
import { Timer } from "lucide-react";
import { useEffect, useState } from "react";
import { Sheet } from "@/components/sheet";
import { Button } from "@/components/ui/button";

export type RecapValue = { asked: string[]; weak: string[]; revealed: string; skipped?: boolean };

const LIMIT = 180;

function clock(s: number) {
  const v = Math.max(0, s);
  return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
}

function lines(s: string) {
  return s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export function RecapSheet({
  open,
  meta,
  onSave,
  onLater,
}: {
  open: boolean;
  meta: string; // 「字节跳动 · 一面 · 14:00–14:52 · 面试护盾已结束」
  onSave: (v: RecapValue) => Promise<void>;
  onLater: () => void;
}) {
  const [asked, setAsked] = useState("");
  const [weak, setWeak] = useState("");
  const [revealed, setRevealed] = useState("");
  const [left, setLeft] = useState(LIMIT);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLeft(LIMIT);
    const id = window.setInterval(() => setLeft((s) => s - 1), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  const n = lines(asked).length;
  const save = async () => {
    setBusy(true);
    try {
      await onSave({ asked: lines(asked), weak: lines(weak), revealed: revealed.trim() });
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string, value: string, set: (s: string) => void, count?: number, rows = 3) => (
    <>
      <div className="mt-5 mb-2 flex justify-between font-semibold">
        <span>{label}</span>
        {count !== undefined && count > 0 && <span className="font-mono text-xs font-normal text-t2">{count}</span>}
      </div>
      <textarea
        aria-label={label}
        value={value}
        rows={rows}
        onChange={(e) => set(e.target.value)}
        className="block w-full resize-none rounded-lg bg-fill px-3 py-2 leading-6 outline-none focus:bg-raised focus:shadow-[0_0_0_1.5px_var(--t1)]"
      />
    </>
  );

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) onLater();
      }}
      className="w-[min(560px,calc(100vw-32px))]"
      title={
        <div className="flex w-full items-start justify-between gap-4">
          <div>
            <div>3 分钟速记</div>
            <div className="mt-1 text-sm font-normal text-t2 tabular-nums">{meta}</div>
          </div>
          <span className="inline-flex h-7 flex-none items-center gap-1.5 rounded-full bg-fill pr-2.5 pl-1.5 font-mono text-[13px] font-medium tabular-nums">
            <Timer className="size-4 text-t2" />
            {clock(left)}
          </span>
        </div>
      }
      actions={
        <>
          <Button variant="text" onClick={onLater}>
            稍后填写
          </Button>
          <Button
            variant="primary"
            disabled={busy || (!asked.trim() && !weak.trim() && !revealed.trim())}
            onClick={save}
          >
            保存
          </Button>
        </>
      }
    >
      {field("被问到的问题", asked, setAsked, n)}
      {field("回答欠佳之处", weak, setWeak)}
      {field("面试官提及的信息", revealed, setRevealed, undefined, 2)}
    </Sheet>
  );
}
