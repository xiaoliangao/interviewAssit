import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, paths } from '../../util/paths.js';
import type { ResumeDoc } from '../doc.js';
import { HTML_THEMES, renderHtmlDoc, type HtmlRenderOptions } from './html.js';
import { LATEX_STYLES, renderLatex, tex as texOf } from './latex.js';

/**
 * 简历模板登记处。
 *
 * ## 为什么是重写而不是 vendor
 *
 * awesome-resume-for-chinese 那份清单查下来，**几个最出名的没有 LICENSE**
 * （CyC2018/Markdown-Resume 3.4k★、OrangeX4 的 Typst 版 956★、
 * liweitianux 849★、xriley/Orbit-Theme 820★ …）。没写许可不等于随便用，
 * 默认是保留所有权利，所以它们一律不进这个仓库。
 *
 * 剩下 MIT / Apache-2.0 的那些也没有直接 vendor，理由不是许可，是形态：
 * 简历模板是**文档**不是库 —— 每份 `.tex` / `.html` 都绑着自己写死的内容
 * 和一套宏。要用它就得重写成吃 `ResumeDoc` 的形状，那时候留下的已经不是
 * 原文件，而是一个既背着许可义务、又会随上游漂移的复制品。
 *
 * 所以这里是**参考版式重写**，每一套注明参考来源和它的许可。
 * 版式取舍（双栏怎么分、小标题怎么排、留多少白）本身不受版权保护。
 *
 * ## LaTeX 是可选增强，不是默认
 *
 * 中文 LaTeX 要 XeLaTeX + ctex + 中文字体。这个项目已经立过规矩
 * （plan S1.7）：没有系统 Chrome 也要能出 PDF。同一条规矩在这里就是
 * **没装 TeX 也要能出简历** —— 所以 HTML 五套是地板，LaTeX 五套是天花板。
 */

export interface TemplateCredit {
  /** 参考了谁的版式 */
  source: string;
  url: string;
  license: string;
}

export interface ResumeTemplate {
  id: string;
  name: string;
  /** 一句话说清它适合谁。**选模板的人要的是这句，不是"现代简约大气"** */
  note: string;
  engine: 'html' | 'latex';
  credit: TemplateCredit | null;
  /** 用户自己导入的 */
  custom?: boolean;
}

export const BUILTIN_TEMPLATES: ResumeTemplate[] = [
  // ── HTML：不需要任何额外安装 ────────────────────────────────────────
  {
    id: 'classic',
    name: '经典',
    note: '深蓝小标题配细下划线。最不容易出错的那种，投哪儿都不失分。',
    engine: 'html',
    credit: null,
  },
  {
    id: 'minimal',
    name: '极简',
    note: '全灰阶，只靠字重和留白分层。投传统行业、国企不会显得轻浮。',
    engine: 'html',
    credit: { source: 'crispgm/resume', url: 'https://github.com/crispgm/resume', license: 'MIT' },
  },
  {
    id: 'sidebar',
    name: '左侧栏',
    note: '联系方式和教育钉在左边，经历占右边。同样纸面能多塞三分之一，超过两页就别用。',
    engine: 'html',
    credit: { source: 'Lxxyx/LxxyxResume', url: 'https://github.com/Lxxyx/LxxyxResume', license: 'MIT' },
  },
  {
    id: 'timeline',
    name: '时间轴',
    note: '左侧一条竖线串起经历。适合履历连续的人 —— 反过来，有空窗期它会画得很明显。',
    engine: 'html',
    credit: { source: 'zhaoky/flqin', url: 'https://github.com/zhaoky/flqin', license: 'MIT' },
  },
  {
    id: 'compact',
    name: '高密度',
    note: '压到一页。国内 HR 平均看十几秒，能一页说完就别让人翻页。',
    engine: 'html',
    credit: { source: 'NewFuture/CV', url: 'https://github.com/NewFuture/CV', license: 'MIT' },
  },

  // ── LaTeX：需要 tectonic 或 xelatex ─────────────────────────────────
  {
    id: 'tex-deedy',
    name: 'Deedy 双栏',
    note: '左窄右宽的经典双栏。信息密度高，排版最讲究的一套。',
    engine: 'latex',
    credit: {
      source: 'dyweb/Deedy-Resume-for-Chinese',
      url: 'https://github.com/dyweb/Deedy-Resume-for-Chinese',
      license: 'Apache-2.0',
    },
  },
  {
    id: 'tex-bar',
    name: '竖条标题',
    note: '单栏，小标题左边一条竖色条。中文 LaTeX 简历里最常见的那个样子。',
    engine: 'latex',
    credit: { source: 'billryan/resume', url: 'https://github.com/billryan/resume', license: 'MIT' },
  },
  {
    id: 'tex-formal',
    name: '中式正式',
    note: '居中姓名、宋体小标题、全横线分隔。国企、事业单位、传统行业。',
    engine: 'latex',
    credit: { source: 'hijiangtao/resume', url: 'https://github.com/hijiangtao/resume', license: 'MIT' },
  },
  {
    id: 'tex-plain',
    name: '无色学术',
    note: '不用任何颜色，字距和留白撑起层次。适合研究岗和申请读研。',
    engine: 'latex',
    credit: { source: 'geekplux/cv_resume', url: 'https://github.com/geekplux/cv_resume', license: 'MIT' },
  },
  {
    id: 'tex-dense',
    name: 'LaTeX 高密度',
    note: '行距和页边距压到还能读的下限。经历多又想控制在一页时用。',
    engine: 'latex',
    credit: { source: 'luooofan/resume', url: 'https://github.com/luooofan/resume', license: 'MIT' },
  },
];

// ── 用户自己导入的模板 ────────────────────────────────────────────────────

/**
 * 导入的模板放哪。和事实库分开：它是偏好不是事实，
 * 丢了重新导入就行，不该跟着事实库一起进备份的关键路径。
 */
function customDir(): string {
  return path.join(paths.data, 'templates');
}

export interface CustomTemplateInput {
  /** 文件名里会用到，所以限制成安全字符 */
  id: string;
  name: string;
  note?: string;
  engine: 'html' | 'latex';
  /** HTML 模板是一段 CSS；LaTeX 模板是完整的 .tex（用 {{}} 占位） */
  content: string;
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,38}$/;

export class BadTemplate extends Error {}

/**
 * 导入一套自己的模板。
 *
 * **HTML 模板导入的是 CSS，不是 HTML。** 这不是偷懒，是刻意的：
 * 骨架（哪些内容、什么顺序、占位符怎么标）由 `doc.ts` 和 `html.ts` 定，
 * 让用户换掉整个 HTML 生成器意味着他能绕开「待补占位符要显眼」
 * 这类闸门 —— 而那正是防止一份没写完的简历被发出去的东西。
 * 换 CSS 能做到的外观变化已经覆盖了绝大多数需求。
 *
 * LaTeX 则给完整源码：那边本来就得自己写宏，而且它的产物同样过闸门 ——
 * 占位符文本是从 `ResumeDoc` 来的，模板删不掉它，只能决定长什么样。
 */
export function importTemplate(input: CustomTemplateInput): ResumeTemplate {
  const id = input.id.trim().toLowerCase();
  if (!ID_RE.test(id)) {
    throw new BadTemplate('模板 id 只能是小写字母、数字和连字符，最长 39 位。');
  }
  if (BUILTIN_TEMPLATES.some((t) => t.id === id)) {
    throw new BadTemplate(`${id} 和内置模板重名。换一个名字 —— 覆盖内置模板会让「换回默认」变成一件做不到的事。`);
  }
  if (!input.content.trim()) throw new BadTemplate('模板内容是空的。');

  if (input.engine === 'latex') {
    // 至少要能认出这是份 LaTeX 文档，并且留了正文的位置
    if (!/\\documentclass/.test(input.content)) {
      throw new BadTemplate('LaTeX 模板要是一份完整文档（缺 \\documentclass）。');
    }
    if (!input.content.includes('{{body}}')) {
      throw new BadTemplate(
        '模板里没有 {{body}} —— 正文会插在这个位置。可用的占位符：' +
          '{{name}} {{role}} {{contacts}} {{summary}} {{body}}',
      );
    }
  } else if (/<\s*script/i.test(input.content)) {
    // CSS 里出现 <script 只有一种可能：这其实是个 HTML 文件。
    // 简历会被 printToPDF 渲染，那是个真实的浏览器环境。
    throw new BadTemplate('HTML 模板导入的是 CSS，不是 HTML 文件。检测到 <script>，拒绝导入。');
  }

  const dir = ensureDir(customDir());
  const file = path.join(dir, `${id}.${input.engine === 'latex' ? 'tex' : 'css'}`);
  fs.writeFileSync(file, input.content, 'utf8');
  fs.writeFileSync(
    path.join(dir, `${id}.json`),
    `${JSON.stringify({ id, name: input.name.trim() || id, note: input.note ?? '', engine: input.engine }, null, 2)}\n`,
    'utf8',
  );
  return { id, name: input.name.trim() || id, note: input.note ?? '自己导入的', engine: input.engine, credit: null, custom: true };
}

export function removeTemplate(id: string): boolean {
  const dir = customDir();
  let gone = false;
  for (const ext of ['css', 'tex', 'json']) {
    const f = path.join(dir, `${id}.${ext}`);
    if (fs.existsSync(f)) {
      fs.unlinkSync(f);
      gone = true;
    }
  }
  return gone;
}

export function customTemplates(): ResumeTemplate[] {
  const dir = customDir();
  if (!fs.existsSync(dir)) return [];
  const out: ResumeTemplate[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Record<string, string>;
      if (!m.id || !ID_RE.test(m.id)) continue;
      out.push({
        id: m.id,
        name: m.name || m.id,
        note: m.note || '自己导入的',
        engine: m.engine === 'latex' ? 'latex' : 'html',
        credit: null,
        custom: true,
      });
    } catch {
      // 坏掉的一份不该让整个列表打不开
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function allTemplates(): ResumeTemplate[] {
  return [...BUILTIN_TEMPLATES, ...customTemplates()];
}

export function findTemplate(id: string): ResumeTemplate | null {
  return allTemplates().find((t) => t.id === id) ?? null;
}

function customContent(t: ResumeTemplate): string {
  const f = path.join(customDir(), `${t.id}.${t.engine === 'latex' ? 'tex' : 'css'}`);
  if (!fs.existsSync(f)) throw new BadTemplate(`模板 ${t.id} 的文件不见了。重新导入一次。`);
  return fs.readFileSync(f, 'utf8');
}

/** 渲染成 HTML。LaTeX 模板也有 HTML 版 —— 预览和对照表要用，而且它不依赖 TeX。 */
export function renderTemplateHtml(
  doc: ResumeDoc,
  templateId: string,
  opts: HtmlRenderOptions = {},
): string {
  const t = findTemplate(templateId);
  if (t?.custom && t.engine === 'html') return renderHtmlDoc(doc, customContent(t), opts);
  // LaTeX 模板的 HTML 预览退回 classic：预览要的是「内容对不对」，
  // 假装能在浏览器里复刻 LaTeX 的排版只会让人对最终产物有错误预期
  const theme = HTML_THEMES[templateId] ?? HTML_THEMES.classic!;
  return renderHtmlDoc(doc, theme, opts);
}

/** 渲染成 .tex 源码。只有 latex 引擎的模板能调。 */
export function renderTemplateLatex(doc: ResumeDoc, templateId: string): string {
  const t = findTemplate(templateId);
  if (!t || t.engine !== 'latex') throw new BadTemplate(`${templateId} 不是 LaTeX 模板。`);
  if (t.custom) return fillCustomLatex(customContent(t), doc);
  return renderLatex(doc, templateId.replace(/^tex-/, ''));
}

/**
 * 用户导入的 .tex 里填占位符。
 *
 * 刻意只支持五个占位符，不做通用模板语言：一个能表达任意逻辑的模板引擎
 * 就是一个能绕开闸门的执行环境。正文由我们生成，模板只决定它放在哪、
 * 周围长什么样。
 */
function fillCustomLatex(source: string, doc: ResumeDoc): string {
  const { renderLatexBodyOnly } = latexBody(doc);
  return source
    .replace(/\{\{name\}\}/g, texOf(doc.name))
    .replace(/\{\{role\}\}/g, texOf(doc.targetRole ?? ''))
    .replace(/\{\{contacts\}\}/g, doc.contacts.map((c) => texOf(c.value)).join(' \\textperiodcentered{} '))
    .replace(/\{\{summary\}\}/g, doc.summary ? texOf(doc.summary.text) : '')
    .replace(/\{\{body\}\}/g, renderLatexBodyOnly);
}

function latexBody(doc: ResumeDoc): { renderLatexBodyOnly: string } {
  // 拿完整文档，把 preamble 和 \begin{document} 之前的部分切掉
  const full = renderLatex(doc, 'bar');
  const a = full.indexOf('\\begin{document}');
  const b = full.lastIndexOf('\\end{document}');
  if (a === -1 || b <= a) return { renderLatexBodyOnly: '' };
  const inner = full.slice(a + '\\begin{document}'.length, b);
  // 抬头由用户模板自己排，这里只给小节正文
  const first = inner.indexOf('\\section*{');
  return { renderLatexBodyOnly: first === -1 ? inner.trim() : inner.slice(first).trim() };
}

export { HTML_THEMES, LATEX_STYLES };
