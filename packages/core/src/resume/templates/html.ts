import { splitPlaceholders, type ResumeBullet, type ResumeDoc } from '../doc.js';

/**
 * HTML 模板：一套语义骨架 + 若干套 CSS。
 *
 * 不给每个模板各写一份 HTML 生成器，理由和拆出 `doc.ts` 是同一条：
 * 「工作经历排在项目经历前面」「待补占位符要显眼」这类规则，
 * 抄第二份就会有抄漏的那一次，而抄漏了不报错 ——
 * 只是某个人的简历少了一段经历，或者把「【请补充边界】」印进了要发出去的 PDF。
 *
 * 骨架的类名是对外契约：用户导入自己的 CSS 时，认的就是这些名字。
 * 所以它们不能随手改名，改了等于把别人导入的模板悄悄弄坏。
 *
 * ## 类名契约
 *
 * ```
 * .resume              根
 *   .r-head              抬头
 *     .r-name            姓名
 *     .r-role            目标岗位（可能没有）
 *     .r-contacts > .r-contact > .r-contact-k / .r-contact-v
 *   .r-summary           个人概述（可能没有）
 *   .r-section           一个小节
 *     .r-section-title   小标题
 *     .r-entry           一个条目（工作 / 教育）
 *       .r-entry-head > .r-what / .r-when
 *       .r-sub
 *     .r-bullets > .r-bullet
 *       .r-todo          待补占位符 —— 必须显眼，它是「这份还不能发」的信号。
 *                        样子写死在行内，不属于这份契约：导入的 CSS 不能碰它
 *       .r-claimref      对照表用的 claim id（只在草稿模式出现）
 * ```
 */

/**
 * 待补占位符的样子，写在行内、带 `!important`。
 *
 * 它是「这份还不能发出去」的信号，所以不归模板管：导入的 CSS 能换掉别的一切，
 * 唯独不能把它藏起来或印得和正文一样。行内的 `!important` 是作者样式里优先级
 * 最高的一层 —— 写在 `<style>` 里的话，一条够长的选择器链就能压过去。
 * 能从祖先那边继承过来把它弄没的几项（字号 0、透明字色、`visibility`）在这里一并钉住。
 */
const TODO_LOCK = [
  'display:inline', 'visibility:visible', 'opacity:1', 'position:static',
  'font-size:max(1em,8pt)', 'color:#8a5a00', '-webkit-text-fill-color:#8a5a00',
  'background:#fff3cd', 'border-bottom:1px dashed #c9911d', 'padding:0 2px',
  'clip-path:none', 'filter:none', 'transform:none', 'text-indent:0', 'letter-spacing:normal',
].map((d) => `${d}!important`).join(';');

export function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

/**
 * 占位符包成 `.r-todo`。
 *
 * 切分在 `doc.ts` 里做，这里只负责包。让每个模板自己正则去找占位符，
 * 等于把「哪些形态算待补」这条判断复制 N 份 —— 漏认一种的那一份，
 * 会把待补文本原样印进最终 PDF。
 */
function bulletHtml(b: ResumeBullet, showClaimRefs: boolean): string {
  const body = splitPlaceholders(b)
    .map((p) => (p.placeholder ? `<span class="r-todo" style="${TODO_LOCK}">${esc(p.text)}</span>` : esc(p.text)))
    .join('');
  const ref = showClaimRefs && b.claimId ? ` <span class="r-claimref">[${esc(b.claimId)}]</span>` : '';
  return body + ref;
}

export interface HtmlRenderOptions {
  showClaimRefs?: boolean;
}

/** 语义骨架。所有 HTML 模板共用，模板只换 CSS。 */
export function renderSkeleton(doc: ResumeDoc, opts: HtmlRenderOptions = {}): string {
  const refs = Boolean(opts.showClaimRefs);
  const head =
    `<header class="r-head">` +
    `<h1 class="r-name">${esc(doc.name)}</h1>` +
    (doc.targetRole ? `<div class="r-role">${esc(doc.targetRole)}</div>` : '') +
    `<div class="r-contacts">` +
    doc.contacts
      .map(
        (c) =>
          `<span class="r-contact"><span class="r-contact-k">${esc(c.key)}</span>` +
          `<span class="r-contact-v">${esc(c.value)}</span></span>`,
      )
      .join('') +
    `</div></header>`;

  const summary = doc.summary
    ? `<p class="r-summary">${bulletHtml(doc.summary, false)}</p>`
    : '';

  const sections = doc.sections
    .map((s) => {
      const entries = s.entries
        .map(
          (e) =>
            `<div class="r-entry">` +
            `<div class="r-entry-head"><span class="r-what">${esc(e.what)}</span>` +
            `<span class="r-when">${esc(e.when)}</span></div>` +
            (e.sub ? `<div class="r-sub">${esc(e.sub)}</div>` : '') +
            (e.bullets.length
              ? `<ul class="r-bullets">${e.bullets
                  .map((b) => `<li class="r-bullet">${bulletHtml(b, refs)}</li>`)
                  .join('')}</ul>`
              : '') +
            `</div>`,
        )
        .join('');
      const loose = s.bullets.length
        ? `<ul class="r-bullets">${s.bullets
            .map((b) => `<li class="r-bullet">${bulletHtml(b, refs)}</li>`)
            .join('')}</ul>`
        : '';
      return `<section class="r-section"><h2 class="r-section-title">${esc(s.title)}</h2>${entries}${loose}</section>`;
    })
    .join('');

  return `<div class="resume">${head}${summary}${sections}</div>`;
}

// ── 基础样式。所有主题都建立在它上面 ──────────────────────────────────────
//
// 打印相关的几条不在主题里：页边距、字号下限、避免在条目中间分页。
// 主题可以覆盖颜色和排布，但不该有权把简历排成两页半。

const BASE = `
*{box-sizing:border-box}
@page{size:A4;margin:0}
body{margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.resume{padding:14mm 14mm 12mm;font-size:10.5pt;line-height:1.55;
  font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",-apple-system,"Helvetica Neue",Arial,sans-serif}
.r-name{margin:0}
.r-contacts{display:flex;flex-wrap:wrap;gap:0 3mm}
.r-contact-k{display:none}
.r-bullets{margin:0;padding-left:5mm}
.r-bullet{margin:0 0 1.6mm}
/* 一个条目不该被分页切成两半 —— HR 翻到第二页看到半条经历，
   得到的印象是「这人排版都做不好」，而那不是你的锅 */
.r-entry{break-inside:avoid;page-break-inside:avoid}
.r-section-title{break-after:avoid;page-break-after:avoid}
.r-claimref{color:#9aa0a6;font-size:8pt}
`;

export interface HtmlTheme {
  id: string;
  css: string;
}

/**
 * 五套主题。
 *
 * 都是重写的，不是拷贝 —— 版式参考见各自的 `credit`（见 `index.ts`）。
 * 简历模板的价值在版式取舍上，而版式不受版权保护；照抄 CSS 则会
 * 连着许可义务一起抄进来，而且上游一改就漂移。
 */
export const HTML_THEMES: Record<string, string> = {
  // 深蓝小标题 + 细下划线。最不容易出错的那种，默认。
  classic: `
.resume{--ink:#16181d;--muted:#5b6472;--rule:#d8dde5;--accent:#1f4e79;color:var(--ink)}
.r-name{font-size:20pt;letter-spacing:.5px;margin-bottom:1.5mm}
.r-role{color:var(--accent);font-size:10.5pt;margin-bottom:1.5mm}
.r-contacts{color:var(--muted);font-size:9pt;margin-bottom:4mm}
.r-contact+.r-contact::before{content:"·";margin-right:3mm;color:var(--rule)}
.r-section-title{font-size:11pt;color:var(--accent);margin:6mm 0 2mm;
  border-bottom:1px solid var(--rule);padding-bottom:1mm;letter-spacing:.5px}
.r-entry{margin-bottom:3mm}
.r-entry-head{display:flex;justify-content:space-between;gap:6mm}
.r-what{font-weight:600}
.r-when{color:var(--muted);font-size:9pt;white-space:nowrap}
.r-sub{color:var(--muted);font-size:9.5pt;margin-bottom:1mm}
.r-summary{margin:0 0 2mm}
`,

  // 全灰阶，只靠字重和留白分层。投偏传统的公司不会出错。
  minimal: `
.resume{--ink:#111;--muted:#666;--rule:#ddd;color:var(--ink);font-size:10pt}
.r-name{font-size:17pt;font-weight:600;letter-spacing:1px}
.r-role{color:var(--muted);font-size:10pt;margin-top:1mm}
.r-contacts{color:var(--muted);font-size:9pt;margin:2mm 0 5mm;gap:0 4mm}
.r-section-title{font-size:9.5pt;font-weight:700;letter-spacing:2px;
  text-transform:uppercase;margin:5mm 0 2mm;color:var(--ink)}
.r-entry{margin-bottom:3mm}
.r-entry-head{display:flex;justify-content:space-between;gap:6mm}
.r-what{font-weight:600}
.r-when{color:var(--muted);font-size:9pt;white-space:nowrap;font-variant-numeric:tabular-nums}
.r-sub{color:var(--muted);font-size:9.5pt;margin-bottom:1mm}
.r-summary{margin:0 0 3mm;color:var(--muted)}
`,

  // 左侧栏：姓名、联系方式、教育钉在左边，经历在右边。
  // 双栏在 A4 上能多塞三分之一的内容，代价是不适合超过两页。
  sidebar: `
.resume{--ink:#1b1d21;--muted:#6a7079;--rule:#e2e5ea;--accent:#0f766e;
  color:var(--ink);display:grid;grid-template-columns:52mm 1fr;gap:0 7mm;padding:0}
.r-head{grid-column:1;background:#f6f8f9;padding:14mm 6mm 6mm;height:100%}
.r-name{font-size:16pt;font-weight:600;line-height:1.25}
.r-role{color:var(--accent);font-size:9.5pt;margin-top:1.5mm}
.r-contacts{display:block;margin-top:4mm;font-size:8.5pt;color:var(--muted)}
.r-contact{display:block;margin-bottom:1.5mm;word-break:break-all}
.r-contact-k{display:block;font-size:7.5pt;letter-spacing:1px;color:#9aa2ab}
.r-summary{grid-column:2;margin:14mm 6mm 0 0;color:var(--muted)}
.r-section{grid-column:2;margin:0 6mm 0 0}
.r-section:first-of-type{margin-top:14mm}
.r-section-title{font-size:10pt;color:var(--accent);font-weight:700;
  letter-spacing:1px;margin:4mm 0 2mm}
.r-entry{margin-bottom:3mm}
.r-entry-head{display:flex;justify-content:space-between;gap:5mm}
.r-what{font-weight:600}
.r-when{color:var(--muted);font-size:8.5pt;white-space:nowrap}
.r-sub{color:var(--muted);font-size:9pt;margin-bottom:1mm}
`,

  // 左侧一条竖线串起时间。适合经历连续、想强调成长轨迹的人；
  // 反过来，有空窗期的话这个版式会把空窗画得很明显。
  timeline: `
.resume{--ink:#191c1f;--muted:#666d75;--rule:#dfe3e8;--accent:#b4531f;color:var(--ink)}
.r-name{font-size:19pt;font-weight:600}
.r-role{color:var(--accent);font-size:10pt;margin-top:1mm}
.r-contacts{color:var(--muted);font-size:9pt;margin:2mm 0 5mm}
.r-contact+.r-contact::before{content:"|";margin-right:3mm;color:var(--rule)}
.r-section-title{font-size:10.5pt;color:var(--accent);margin:5mm 0 2.5mm;font-weight:700}
.r-entry{position:relative;padding-left:6mm;margin-bottom:3.5mm;
  border-left:1px solid var(--rule)}
.r-entry::before{content:"";position:absolute;left:-2.2px;top:2.2mm;
  width:4.4px;height:4.4px;border-radius:50%;background:var(--accent)}
.r-entry-head{display:flex;justify-content:space-between;gap:5mm}
.r-what{font-weight:600}
.r-when{color:var(--muted);font-size:9pt;white-space:nowrap}
.r-sub{color:var(--muted);font-size:9.5pt;margin-bottom:1mm}
.r-summary{margin:0 0 3mm}
`,

  // 高密度。国内 HR 平均看一份简历十几秒，能一页说完就别翻页。
  compact: `
.resume{--ink:#15171a;--muted:#5f666e;--rule:#e0e3e7;--accent:#24405e;
  color:var(--ink);font-size:9.5pt;line-height:1.42;padding:11mm 12mm 9mm}
.r-name{font-size:15pt;font-weight:700;display:inline}
.r-role{display:inline;color:var(--muted);font-size:10pt;margin-left:3mm}
.r-contacts{color:var(--muted);font-size:8.5pt;margin:1.5mm 0 3mm;gap:0 2.5mm}
.r-contact+.r-contact::before{content:"·";margin-right:2.5mm;color:var(--rule)}
.r-section-title{font-size:9.5pt;color:var(--accent);font-weight:700;
  margin:3.2mm 0 1.2mm;border-bottom:1px solid var(--rule);padding-bottom:.6mm}
.r-entry{margin-bottom:1.8mm}
.r-entry-head{display:flex;justify-content:space-between;gap:4mm}
.r-what{font-weight:600}
.r-when{color:var(--muted);font-size:8.5pt;white-space:nowrap}
.r-sub{color:var(--muted);font-size:8.8pt}
.r-bullets{padding-left:4.2mm}
.r-bullet{margin:0 0 .9mm}
.r-summary{margin:0 0 2mm;color:var(--muted)}
`,
};

/** 拼成一个完整的、自包含的 HTML 文档。 */
export function renderHtmlDoc(
  doc: ResumeDoc,
  css: string,
  opts: HtmlRenderOptions = {},
): string {
  const title = `${doc.name}${doc.targetRole ? ` - ${doc.targetRole}` : ''}`;
  return `<meta charset="utf-8"><title>${esc(title)}</title>
<style>${BASE}${css}</style>
${renderSkeleton(doc, opts)}`;
}

export { BASE as BASE_CSS };
