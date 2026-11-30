// 设置页里的小节：14 / 20、600 的小标题（右边可带一段 t2 说明），下面是内容。
import type { ReactNode } from "react";

export function Section({
  title,
  aside,
  children,
}: {
  title: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mt-8">
      <h4 className="m-0 flex items-center justify-between text-sm leading-5 font-semibold">
        {title}
        {aside && <span className="font-normal text-t2">{aside}</span>}
      </h4>
      {children}
    </section>
  );
}
