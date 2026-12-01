// 填表面板的复制模式（BRW-09～11，原型 r10-fill-capsule）：网申助手没把握或还没适配的网站，你自己逐项复制粘贴。
// 这里只拿到打码后的显示值；点一行由后端从登记库取真实值写进剪贴板（标成机密），60 秒后还是它就清掉。
import { useQuery } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FileCard } from "@/components/file-card";
import { GroupLabel } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Browser, type CopyField } from "@/mygo";

// 电话、邮箱这类按等宽数字显示
const monoKey = (key: string) => /phone|mobile|email|mail|id_number/.test(key);

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function CopyPanel({
  title,
  onClose,
  onSubmitted,
}: {
  title?: string;
  onClose: () => void;
  onSubmitted?: () => void; // 网申的复制模式：「我已提交」打开确认
}) {
  const fields = useQuery({
    queryKey: ["browser", "copy"],
    queryFn: () => Browser.copyFields(),
    meta: { tables: ["registry_fields"] },
  });
  const files = useQuery({
    queryKey: ["browser", "files"],
    queryFn: () => Browser.copyFiles(),
    meta: { tables: ["attachments"] },
  });
  const [copied, setCopied] = useState<string>();
  const [error, setError] = useState<string>();
  const timer = useRef<number>(undefined);

  const copy = async (f: CopyField) => {
    setError(undefined);
    try {
      await Browser.copy(f.key);
      setCopied(f.key);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(undefined), 1500);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const groups = new Map<string, CopyField[]>();
  for (const f of fields.data ?? [])
    groups.set(f.group, [...(groups.get(f.group) ?? []), f]);

  return (
    <aside
      aria-label="复制资料"
      className="flex h-full min-h-0 flex-col shadow-[inset_var(--hair)_0_0_var(--edge)]"
    >
      <div className="drag flex h-14 flex-none items-center gap-2 pr-3 pl-6">
        <span className="min-w-0 flex-1 truncate font-semibold">
          {title || "复制资料"}
        </span>
        <Button
          variant="icon"
          className="no-drag"
          aria-label="收起"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {[...groups].map(([group, rows]) => (
          <section key={group}>
            <GroupLabel>{group}</GroupLabel>
            {rows.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => copy(f)}
                aria-label={`复制${f.label}`}
                className={cn(
                  "grid h-9 w-full grid-cols-[64px_1fr_20px] items-center rounded-lg px-3 text-left outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-t1",
                  copied === f.key ? "bg-sel" : "hover:bg-hover",
                )}
              >
                <span className="text-t2">{f.label}</span>
                <span
                  className={cn("min-w-0 truncate", monoKey(f.key) && "num")}
                >
                  {f.display}
                </span>
                {copied === f.key && (
                  <Check className="size-4 stroke-[1.5] text-t2" />
                )}
              </button>
            ))}
          </section>
        ))}
        {(files.data ?? []).length > 0 && (
          <section>
            <GroupLabel>简历附件</GroupLabel>
            {(files.data ?? []).map((f) => (
              <DragCard
                key={f.id}
                id={f.id}
                title={f.title}
                meta={`${fileSize(f.size)} · 拖到网页的上传框`}
              />
            ))}
          </section>
        )}
        {/* 登记和简历附件都没有时说明为什么是空的（12-01 加） */}
        {fields.isSuccess &&
          files.isSuccess &&
          groups.size === 0 &&
          (files.data ?? []).length === 0 && (
            <p className="m-0 px-3 py-8 text-center text-t2">
              登记里还没有资料
            </p>
          )}
        {error && <p className="mx-3 mt-3 mb-0 text-seal">{error}</p>}
      </div>
      {/* 「我已提交」只在网申的复制模式下出现（12-01 改）：平时点了只是收起，容易误会 */}
      {onSubmitted && (
        <div className="flex flex-none justify-end p-3">
          <Button onClick={onSubmitted}>我已提交</Button>
        </div>
      )}
    </aside>
  );
}

// 简历 PDF 拖进网页的上传框（BRW-09）：网页里发起的拖拽带不出文件，所以把卡片的位置报给后端，
// 后端在同一位置放一块原生的拖拽源（带文件 URL）。面板收起或卡片消失时撤下。
const dragSlots = new Map<
  number,
  { x: number; y: number; width: number; height: number }
>();
let dragTimer: number | undefined;
function reportDragSlots() {
  window.clearTimeout(dragTimer);
  dragTimer = window.setTimeout(
    () =>
      void Browser.setFileDragSlots(
        [...dragSlots].map(([id, rect]) => ({ id, rect })),
      ),
    50,
  );
}

function DragCard({
  id,
  title,
  meta,
}: {
  id: number;
  title: string;
  meta: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const report = () => {
      const r = el.getBoundingClientRect();
      dragSlots.set(id, {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      });
      reportDragSlots();
    };
    const observer = new ResizeObserver(report);
    observer.observe(el);
    const scroller = el.closest(".overflow-y-auto");
    scroller?.addEventListener("scroll", report);
    window.addEventListener("resize", report);
    report();
    return () => {
      observer.disconnect();
      scroller?.removeEventListener("scroll", report);
      window.removeEventListener("resize", report);
      dragSlots.delete(id);
      reportDragSlots();
    };
  }, [id]);
  return <FileCard ref={ref} title={title} meta={meta} />;
}
