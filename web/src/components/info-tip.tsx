// 小提示（DESIGN.md「小提示卡片」）：ⓘ 16px，点开宽 320；标题一行、编号步骤、最后一行官方链接和核对日期。
// 只用在要去 App 外面操作的设置旁边；Esc 或点外面关闭。
import { Info } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

export function InfoTip({
  title,
  steps,
  link,
  checked,
  note,
  onOpenLink,
}: {
  title: string;
  steps: ReactNode[];
  link: string;
  checked: string;
  note?: string; // 步骤之后的一句补充，比如「组织名下的仓库可能需要组织管理员批准」
  onOpenLink: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <span ref={box} className="relative inline-flex">
      <button
        type="button"
        aria-label={title}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="grid size-6 place-items-center rounded-md text-t2 outline-none hover:text-t1 focus-visible:outline-2 focus-visible:outline-t1"
      >
        <Info className="size-4 stroke-[1.5]" />
      </button>
      {open && (
        <div
          role="dialog"
          className="absolute top-7 left-0 z-20 w-80 rounded-xl bg-raised p-4 font-normal shadow-[0_16px_40px_var(--shade),0_0_0_var(--hair)_var(--edge)]"
        >
          <div className="font-semibold">{title}</div>
          <ol className="m-0 mt-2 flex list-decimal flex-col gap-1 pl-5">
            {steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          {note && <p className="m-0 mt-2 text-t2">{note}</p>}
          <div className="mt-3 flex justify-between text-xs leading-4 text-t2">
            <button
              type="button"
              className="truncate text-left hover:text-t1"
              onClick={onOpenLink}
            >
              {link}
            </button>
            <span className="num flex-none pl-2">{checked} 核对</span>
          </div>
        </div>
      )}
    </span>
  );
}
