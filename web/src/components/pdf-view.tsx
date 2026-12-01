// 简历预览（APP-06、35）：用 pdf.js 把排好的 PDF 逐页画出来，在同一坐标上叠「和母版不同」的浅灰底和朱红下划线。
// 新的 PDF 画好之前一直显示上一版（排版时不闪白）。标记的位置用 PDF 的点（1/72 英寸），原点在页面左上角。
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfRect = [
  left: number,
  top: number,
  right: number,
  bottom: number,
];

export type PdfMark = {
  id: string;
  page: number; // 从 0 起
  rect: PdfRect;
  kind: "changed" | "flag";
};

type Rendered = { width: number; height: number; image: string }[];

export function PdfView({
  data,
  width,
  marks = [],
  active,
  onMark,
  className,
}: {
  data?: Uint8Array;
  width: number; // 纸面宽度（CSS 像素）
  marks?: PdfMark[];
  active?: string;
  onMark?: (id: string, at: DOMRect) => void;
  className?: string;
}) {
  const [pages, setPages] = useState<Rendered>();
  const [points, setPoints] = useState<number[]>([]); // 每页宽多少点，换算标记位置用
  const seq = useRef(0);

  useEffect(() => {
    if (!data) return;
    const mine = ++seq.current;
    // pdf.js 会接管传进去的缓冲区，给它一份拷贝
    const task = getDocument({ data: data.slice() });
    (async () => {
      const doc = await task.promise;
      const scale = window.devicePixelRatio || 2;
      const out: Rendered = [];
      const widths: number[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: (width / base.width) * scale,
        });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        await page.render({ canvas, viewport }).promise;
        out.push({
          width,
          height: (width * base.height) / base.width,
          image: canvas.toDataURL("image/png"),
        });
        widths.push(base.width);
      }
      if (mine === seq.current) {
        setPages(out);
        setPoints(widths);
      }
    })()
      .catch(() => {}) // 排坏的 PDF 由后端的回读报出来，这里只保留上一版
      .finally(() => task.destroy());
  }, [data, width]);

  if (!pages) return null;
  return (
    <div className={cn("flex flex-col items-center gap-4", className)}>
      {pages.map((p, i) => {
        const k = p.width / (points[i] || p.width);
        return (
          <div
            key={i}
            className="relative flex-none rounded-[4px] bg-paper shadow-[0_1px_3px_var(--shade)]"
            style={{ width: p.width, height: p.height }}
          >
            <img
              src={p.image}
              alt={`第 ${i + 1} 页`}
              className="block size-full rounded-[4px]"
              draggable={false}
            />
            {marks
              .filter((m) => m.page === i)
              .map((m) => {
                const [l, t, r, b] = m.rect;
                return (
                  <button
                    key={m.id + m.rect.join()}
                    type="button"
                    aria-label={m.kind === "flag" ? "待核实" : "和母版不同"}
                    aria-pressed={active === m.id}
                    onClick={(e) =>
                      onMark?.(m.id, e.currentTarget.getBoundingClientRect())
                    }
                    className={cn(
                      "absolute outline-none focus-visible:outline-2 focus-visible:outline-t1",
                      m.kind === "changed"
                        ? "rounded-[2px] bg-mark-changed mix-blend-multiply"
                        : "border-b-[1.5px] border-seal",
                      active === m.id && "ring-2 ring-t1",
                    )}
                    style={{
                      left: l * k,
                      top: t * k,
                      width: (r - l) * k,
                      height: (b - t) * k,
                    }}
                  />
                );
              })}
          </div>
        );
      })}
    </div>
  );
}
