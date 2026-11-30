// 简历排版验证：换模板、目标页数、样例、预览 / 定稿，排好后用 pdf.js 显示，叠上 cv:// 标记。
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { ResumeLab, type RenderResponse, type Resume, type Template } from "@/mygo";
import sample from "../../../internal/resume/testdata/sample.json";
import long2 from "../../../internal/resume/testdata/long2.json";

GlobalWorkerOptions.workerSrc = workerUrl;

const samples: Record<string, Resume> = { sample: sample as Resume, long2: long2 as Resume };
const issueText: Record<string, string> = {
  pages: "页数超过目标",
  "font-embedding": "有字体没有嵌入",
  "font-face": "用了没指定的字体",
  "field-readback": "有字段读不回来",
  "required-field": "姓名、电话、邮箱读不出",
  "garbled-text": "有乱码",
  "missing-glyph": "有字体里没有的字",
};

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const state = { template: "classic", pages: 1, sample: "sample", preview: true };
let pending = 0; // 只显示最后一次请求的结果
let timer: number | undefined;

export function mountResumeLab(): () => void {
  let alive = true;
  Object.assign(state, { template: "classic", pages: 1, sample: "sample", preview: true });
  bindSeg("#pages", (v) => (state.pages = Number(v)));
  bindSeg("#sample", (v) => (state.sample = v));
  bindSeg("#mode", (v) => (state.preview = v === "preview"));
  ResumeLab.templates().then(
    (templates) => {
      if (!alive) return;
      renderTemplates(templates);
      schedule(0);
    },
    (error) => alive && setStatus(`排版程序没准备好：${String(error)}`),
  );
  // 离开页面：停掉等待中的排版，丢掉还没回来的结果
  return () => {
    alive = false;
    window.clearTimeout(timer);
    pending++;
  };
}

function bindSeg(selector: string, apply: (value: string) => void) {
  const root = $(selector);
  root.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest("button");
    if (!button) return;
    for (const b of root.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === button));
    apply(button.dataset.value!);
    schedule();
  });
}

function renderTemplates(templates: Template[]) {
  const root = $("#templates");
  root.replaceChildren(
    ...templates.map((t) => {
      const button = document.createElement("button");
      button.dataset.key = t.key;
      button.disabled = !t.available;
      button.title = t.available ? "" : `缺字体：${t.missingFonts.join("、")}`;
      button.setAttribute("aria-pressed", String(t.key === state.template));
      button.innerHTML = `${t.name}<span>${t.available ? t.version : "不可用"}</span>`;
      button.addEventListener("click", () => {
        state.template = t.key;
        for (const b of root.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === button));
        schedule();
      });
      return button;
    }),
  );
}

// 改完停 0.3 秒再排；排的时候继续显示上一版（设计「速度和内存」）。
function schedule(delay = 300) {
  window.clearTimeout(timer);
  timer = window.setTimeout(run, delay);
}

async function run() {
  const id = ++pending;
  setStatus("排版中…");
  for (const page of document.querySelectorAll(".pdf .page")) page.classList.add("stale");
  const started = performance.now();
  try {
    const response = await ResumeLab.render({
      template: state.template,
      targetPages: state.pages,
      preview: state.preview,
      document: samples[state.sample]!,
    });
    if (id !== pending) return;
    await showPDF(response);
    showResult(response, performance.now() - started);
    setStatus("");
  } catch (error) {
    if (id !== pending) return;
    for (const page of document.querySelectorAll(".pdf .page")) page.classList.remove("stale");
    setStatus(`排版失败，继续显示上一版：${String(error)}`);
  }
}

async function showPDF(response: RenderResponse) {
  const bytes = Uint8Array.from(atob(response.pdf), (c) => c.charCodeAt(0));
  const task = getDocument({ data: bytes });
  const pdf = await task.promise;
  const scale = 1.4;
  const ratio = window.devicePixelRatio || 1;
  const pages: HTMLElement[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width * ratio);
    canvas.height = Math.floor(viewport.height * ratio);

    await page.render({ canvas, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] }).promise;

    const wrap = document.createElement("div");
    wrap.className = "page";
    wrap.style.maxWidth = `${viewport.width}px`;
    wrap.append(canvas);
    // 回读给的链接位置是 1 倍视口坐标（左上角为原点），换成占整页的百分比，页面缩放时跟着走。
    const pct = (v: number, of: number) => `${((v * scale) / of) * 100}%`;
    for (const link of response.readback.pages[n - 1]?.links ?? []) {
      const [left, top, right, bottom] = link.rect as [number, number, number, number];
      const mark = document.createElement("div");
      mark.className = link.uri.startsWith("cv://claim/") ? "mark claim" : "mark item";
      Object.assign(mark.style, {
        left: pct(left, viewport.width),
        top: pct(top, viewport.height),
        width: pct(right - left, viewport.width),
        height: pct(bottom - top, viewport.height),
      });
      mark.title = link.uri;
      wrap.append(mark);
    }
    pages.push(wrap);
  }
  $("#pdf").replaceChildren(...pages);
  await task.destroy();
}

function showResult(r: RenderResponse, totalMs: number) {
  const links = r.readback.pages.reduce((sum, p) => sum + p.links.length, 0);
  const rows: [string, string][] = [
    ["闸门", r.verdict.allowed ? "通过" : "不通过"],
    ["页数", `${r.pageCount}`],
    ["收紧", r.density === 0 ? "原样" : `第 ${r.density} 档`],
    ["还多", r.overflowLines > 0 ? `${r.overflowLines} 行` : "—"],
    ["标记", r.readback.pages.length ? `${links} 块` : "—"],
    ["字体", r.readback.fontsEmbedded ? "全部嵌入" : "有未嵌入"],
    ["排版", r.attempts.map((a) => `${a.ms} ms`).join(" + ")],
    ["峰值", `${Math.max(0, ...r.attempts.map((a) => a.peakMiB)).toFixed(0)} MiB`],
    ["总耗时", `${Math.round(totalMs)} ms`],
    ["模板", r.templateVersion],
    ["Typst", r.typstVersion.replace(/^typst /, "")],
  ];
  $("#result").replaceChildren(
    ...rows.flatMap(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      return [dt, dd];
    }),
  );
  $("#issues").replaceChildren(
    ...r.verdict.issues.map((issue) => {
      const li = document.createElement("li");
      const what = issueText[issue.code] ?? issue.code;
      const where = [issue.field, issue.itemId, issue.missingCharacters].filter(Boolean).join(" · ");
      li.textContent = where ? `${what}：${where}` : what;
      return li;
    }),
  );
}

function setStatus(text: string) {
  $("#status").textContent = text;
}
