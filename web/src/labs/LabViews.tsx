// 第 1 步验证台挂在「简历」页下面（语音验证台随分段拼一起删了，11-30），正式页面做出来后换掉。元素 id 和 cmd/app/labcheck.go 的自检对应。
import "./lab.css";
import { type ReactNode, useEffect } from "react";
import { useShell } from "@/app/shell-state";
import { Page } from "@/components/layout";
import { ResizeHandle } from "@/components/resize-handle";
import { mountResumeLab } from "./resume-lab";

// 参数和结果放在右边当检查器（和苹果的 Pages、Xcode 一样，左边看内容、右边调参数）；宽度可拖，存在本机。
// 拖动条压在检查器的左边线上，放在外层，因为检查器自己会滚动
function LabFrame({ children }: { children: ReactNode }) {
  const shell = useShell();
  return (
    <div className="lab" style={{ gridTemplateColumns: `minmax(0, 1fr) ${shell.widths.lab}px` }}>
      {children}
      <ResizeHandle pane="lab" edge="left" label="调整检查器宽度" style={{ right: shell.widths.lab - 4 }} />
    </div>
  );
}

function Seg({ id, options }: { id: string; options: [string, string][] }) {
  return (
    <div className="seg" id={id}>
      {options.map(([value, label], i) => (
        <button key={value} type="button" data-value={value} aria-pressed={i === 0}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function ResumeLabView() {
  useEffect(() => mountResumeLab(), []);
  return (
    <Page>
      <LabFrame>
        <aside className="lab-side">
          <section>
            <h2>模板</h2>
            <div id="templates" className="templates" />
          </section>
          <section>
            <h2>目标页数</h2>
            <Seg id="pages" options={[["1", "1 页"], ["2", "2 页"]]} />
          </section>
          <section>
            <h2>样例</h2>
            <Seg id="sample" options={[["sample", "普通"], ["long2", "超长"]]} />
          </section>
          <section>
            <h2>版本</h2>
            <Seg id="mode" options={[["preview", "预览版"], ["final", "定稿版"]]} />
          </section>
          <section>
            <h2>结果</h2>
            <dl id="result" className="facts" />
            <ul id="issues" className="issues" />
          </section>
        </aside>
        <div className="stage">
          <p id="status" className="status" aria-live="polite" />
          <div id="pdf" className="pdf" />
        </div>
      </LabFrame>
    </Page>
  );
}
