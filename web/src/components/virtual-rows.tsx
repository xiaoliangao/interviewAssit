// 长列表只渲染看得见的行（12-01 加，REL-08）：1 万个岗位整表渲染要 1 秒多，滚动只有 40 帧左右。
// 行高按当前第一行量（列表行高度一致）；超过 threshold 行才启用，普通长度照旧整表渲染，行为不变。
// 试过给行加 content-visibility: auto，WebKit 里滚动反而更慢（每帧都要排新露出的行），所以手写窗口。
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

export function VirtualRows<T>({
  items,
  render,
  threshold = 200,
  overscan = 10,
}: {
  items: T[];
  render: (item: T, index: number) => ReactNode;
  threshold?: number;
  overscan?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [rowHeight, setRowHeight] = useState(64);
  const [range, setRange] = useState<[number, number]>([0, 60]);
  const virtual = items.length > threshold;
  const count = items.length;

  useLayoutEffect(() => {
    const el = box.current;
    if (!virtual || !el) return;
    let scroller = el.parentElement;
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    if (!scroller) return;
    const s = scroller;
    const update = () => {
      const first = el.firstElementChild?.firstElementChild;
      const h = first?.getBoundingClientRect().height || 64;
      // 列表在滚动容器里的起点（前面可能还有别的内容）
      const offset =
        el.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop;
      const top = s.scrollTop - offset;
      const start = Math.max(0, Math.floor(top / h) - overscan);
      const end = Math.min(count, Math.ceil((top + s.clientHeight) / h) + overscan);
      setRowHeight((prev) => (Math.abs(prev - h) > 0.5 ? h : prev));
      setRange((prev) => (prev[0] === start && prev[1] === end ? prev : [start, end]));
    };
    update();
    s.addEventListener("scroll", update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(s);
    return () => {
      s.removeEventListener("scroll", update);
      resize.disconnect();
    };
  }, [virtual, count, overscan]);

  if (!virtual) return <>{items.map(render)}</>;
  const [start, end] = range;
  return (
    <div ref={box} style={{ height: count * rowHeight, position: "relative" }}>
      <div style={{ transform: `translateY(${start * rowHeight}px)` }}>
        {items.slice(start, end).map((item, i) => render(item, start + i))}
      </div>
    </div>
  );
}
