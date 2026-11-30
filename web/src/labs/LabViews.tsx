// 第 1 步验证台挂在「简历」「面试」两页下面，正式页面做出来后换掉。元素 id 和 cmd/app/labcheck.go 的自检对应。
import "./lab.css";
import { type ReactNode, useEffect } from "react";
import { useShell } from "@/app/shell-state";
import { Page } from "@/components/layout";
import { ResizeHandle } from "@/components/resize-handle";
import { mountResumeLab } from "./resume-lab";
import { mountVoiceLab } from "./voice-lab";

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

export function VoiceLabView() {
  useEffect(() => mountVoiceLab(), []);
  return (
    <Page>
      <LabFrame>
        <aside className="lab-side">
          <section>
            <h2>问题</h2>
            <textarea
              id="question"
              rows={4}
              defaultValue="请介绍一下你在美团做的订单服务读写分离改造，主从延迟下的读一致性是怎么兜底的？"
            />
          </section>
          <section>
            <h2>术语</h2>
            <input id="terms" defaultValue="Redis, Kafka, QPS, p99, MySQL, 主从延迟, 读写分离" />
          </section>
          <section>
            <h2>面试官模型</h2>
            <input id="model" placeholder="留空用 secrets.json 里的 chat.model" />
          </section>
          <section className="grid3">
            <label>
              句末静音
              <input id="asrMs" type="number" defaultValue={420} min={200} max={6000} step={20} />
            </label>
            <label>
              思考等待
              <input id="thinkMs" type="number" defaultValue={3000} min={200} max={30000} step={100} />
            </label>
            <label>
              垫话
              <input id="fillerMs" type="number" defaultValue={600} min={100} max={10000} step={50} />
            </label>
          </section>
          <section className="actions">
            <button id="start" type="button" className="primary">
              开始
            </button>
            <button id="done" type="button" disabled>
              答完了<kbd>空格</kbd>
            </button>
            <button id="stop" type="button" disabled>
              结束
            </button>
          </section>
          <section>
            <h2>延迟</h2>
            <dl id="stats" className="facts" />
          </section>
        </aside>
        <div className="stage">
          <p id="vstatus" className="status" aria-live="polite" />
          <ol id="transcript" className="transcript" />
          <table id="timing" className="timing">
            <thead>
              <tr>
                <th>轮</th>
                <th>转写定稿</th>
                <th>模型首字</th>
                <th>第一句</th>
                <th>合成首包</th>
                <th>出声</th>
                <th>垫话</th>
                <th>结束方式</th>
              </tr>
            </thead>
            <tbody />
          </table>
        </div>
      </LabFrame>
    </Page>
  );
}
