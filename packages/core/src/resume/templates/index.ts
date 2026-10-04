import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, paths } from '../../util/paths.js';
import type { ResumeDoc } from '../doc.js';
import { checkCss, checkLatex } from './check.js';
import { HTML_THEMES, renderHtmlDoc, type HtmlRenderOptions } from './html.js';
import { LATEX_STYLES, customPreamble, renderLatex, renderLatexBody, tex as texOf } from './latex.js';

/**
 * 简历模板登记处。
 *
 * ## 为什么是重写而不是 vendor
 *
 * awesome-resume-for-chinese 那份清单查下来，几个最出名的没有 LICENSE
 * （CyC2018/Markdown-Resume 3.4k★、OrangeX4 的 Typst 版 956★、
 * liweitianux 849★、xriley/Orbit-Theme 820★ …）。没写许可不等于随便用，
 * 默认是保留所有权利，所以它们一律不进这个仓库。
 *
 * 剩下 MIT / Apache-2.0 的那些也没有直接 vendor，理由不是许可，是形态：
 * 简历模板是文档不是库 —— 每份 `.tex` / `.html` 都绑着自己写死的内容
 * 和一套宏。要用它就得重写成吃 `ResumeDoc` 的形状，那时候留下的已经不是
 * 原文件，而是一个既背着许可义务、又会随上游漂移的复制品。
 *
 * 所以这里是参考版式重写，每一套注明参考来源和它的许可。
 * 版式取舍（双栏怎么分、小标题怎么排、留多少白）本身不受版权保护。
 *
 * ## LaTeX 是可选增强，不是默认
 *
 * 中文 LaTeX 要 XeLaTeX + ctex + 中文字体。这个项目已经立过规矩
 * （plan S1.7）：没有系统 Chrome 也要能出 PDF。同一条规矩在这里就是
 * 没装 TeX 也要能出简历 —— 所以 HTML 五套是地板，LaTeX 五套是天花板。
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
  /** 一句话说清它适合谁。选模板的人要的是这句，不是"现代简约大气" */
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
 * 导入的模板放哪：`config/templates/`。
 *
 * 它是配置，文件就是真源 —— 没有库里的索引，列表就是读这个目录。放在 config/ 下
 * 是为了跟着备份走：导进来的那个原文件，过几个月多半已经找不到了。
 *
 * 早先放在数据根下的 `templates/`（当时的理由是「丢了重新导入就行」）。
 * 旧位置照样读，新导入的只写新位置 —— 不替人挪文件。
 */
function customDir(): string {
  return path.join(paths.data, 'config', 'templates');
}
function legacyDir(): string {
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
  /**
   * 你说它从哪来、什么许可。记下的是你的声明，不是一份证明 ——
   * 但不记的话，三个月后没人说得清这套模板能不能拿去给别人用。
   */
  source?: string;
  license?: string;
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,38}$/;

export class BadTemplate extends Error {}

/**
 * 导入前的校验，返回全部问题。
 *
 * HTML 模板导入的是 CSS，不是 HTML。 这不是偷懒，是刻意的：
 * 骨架（哪些内容、什么顺序、占位符怎么标）由 `doc.ts` 和 `html.ts` 定，
 * 让用户换掉整个 HTML 生成器意味着他能绕开「待补占位符要显眼」
 * 这类闸门 —— 而那正是防止一份没写完的简历被发出去的东西。
 * 换 CSS 能做到的外观变化已经覆盖了绝大多数需求。CSS 自己也能往纸上加字
 * （`content:`），那一条在 `check.ts` 里挡。
 *
 * LaTeX 则给完整源码：那边本来就得自己写宏。它是一门编程语言，挡不住一切 ——
 * 能保证的是正文由我们生成、占位符由我们的宏画、模板自带的字里没有越级用词。
 */
export function templateProblems(input: Pick<CustomTemplateInput, 'engine' | 'content'>): string[] {
  return input.engine === 'latex' ? checkLatex(input.content) : checkCss(input.content);
}

/** 校验 id 和正文，过了返回规整后的 id；不过就抛，一次说全 */
export function assertImportable(input: CustomTemplateInput): string {
  const id = input.id.trim().toLowerCase();
  if (!ID_RE.test(id)) {
    throw new BadTemplate('模板 id 只能是小写字母、数字和连字符，最长 39 位。');
  }
  if (BUILTIN_TEMPLATES.some((t) => t.id === id)) {
    throw new BadTemplate(`${id} 和内置模板重名。换一个名字 —— 覆盖内置模板会让「换回默认」变成一件做不到的事。`);
  }
  if (input.content.length > 512 * 1024) {
    throw new BadTemplate(`${(input.content.length / 1024).toFixed(0)}KB，太大了 —— 模板文件通常几 KB。选错文件了？`);
  }
  const problems = templateProblems(input);
  if (problems.length === 1) throw new BadTemplate(problems[0]);
  if (problems.length > 1) {
    throw new BadTemplate(`这份模板有 ${problems.length} 处要改：\n${problems.map((p, i) => `${i + 1}. ${p}`).join('\n')}`);
  }
  return id;
}

/** 写到一半被打断，不该留下一份能被列出来、却读不出正文的模板 */
function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * 导入一套自己的模板：校验过了才落盘。
 *
 * 要先试排一遍再导入的，走 `preview.ts` 的 `importTemplateChecked` ——
 * 这里只管「格式对不对」，不管「排不排得出来」。
 */
export function importTemplate(input: CustomTemplateInput): ResumeTemplate {
  const id = assertImportable(input);
  const dir = ensureDir(customDir());
  const name = input.name.trim() || id;
  const note = input.note?.trim() || '自己导入的';
  const source = input.source?.trim() || '';
  const license = input.license?.trim() || '';
  // 正文先落、清单后落：清单是「它存在」的标志，正文没写完之前不该出现
  writeAtomic(path.join(dir, `${id}.${input.engine === 'latex' ? 'tex' : 'css'}`), input.content);
  writeAtomic(
    path.join(dir, `${id}.json`),
    `${JSON.stringify({ id, name, note, engine: input.engine, source, license, imported_at: new Date().toISOString() }, null, 2)}\n`,
  );
  return { id, name, note, engine: input.engine, credit: creditOf(source, license), custom: true };
}

function creditOf(source: string, license: string): TemplateCredit | null {
  if (!source && !license) return null;
  return {
    source: source || '没填来源',
    url: /^https?:\/\//.test(source) ? source : '',
    license: license || '没填许可',
  };
}

/**
 * 从文件名起一个没被占用的 id。
 *
 * 下载来的模板十个有八个叫 `resume.tex` / `main.tex`。直接拿文件名当 id，
 * 第二次导入就会悄悄盖掉第一次的那份。
 */
export function freeTemplateId(base: string): string {
  const stem =
    base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'tpl';
  const taken = new Set(allTemplates().map((t) => t.id));
  if (!taken.has(stem)) return stem;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${stem}-${i}`)) return `${stem}-${i}`;
  return `${stem}-${Date.now().toString(36)}`;
}

export function removeTemplate(id: string): boolean {
  // id 会拼进文件名。不校验的话 `../config/providers` 就是一次越界删除
  if (!ID_RE.test(id) || BUILTIN_TEMPLATES.some((t) => t.id === id)) return false;
  let gone = false;
  for (const dir of [customDir(), legacyDir()]) {
    for (const ext of ['css', 'tex', 'json']) {
      const f = path.join(dir, `${id}.${ext}`);
      if (fs.existsSync(f)) {
        fs.unlinkSync(f);
        gone = true;
      }
    }
  }
  return gone;
}

export function customTemplates(): ResumeTemplate[] {
  const out = new Map<string, ResumeTemplate>();
  // 新位置在前：同一个 id 两边都有时以新导入的为准
  for (const dir of [customDir(), legacyDir()]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Record<string, string>;
        if (!m.id || !ID_RE.test(m.id) || out.has(m.id)) continue;
        if (BUILTIN_TEMPLATES.some((t) => t.id === m.id)) continue;
        out.set(m.id, {
          id: m.id,
          name: m.name || m.id,
          note: m.note || '自己导入的',
          engine: m.engine === 'latex' ? 'latex' : 'html',
          credit: creditOf(m.source ?? '', m.license ?? ''),
          custom: true,
        });
      } catch {
        // 坏掉的一份不该让整个列表打不开
      }
    }
  }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function allTemplates(): ResumeTemplate[] {
  return [...BUILTIN_TEMPLATES, ...customTemplates()];
}

export function findTemplate(id: string): ResumeTemplate | null {
  return allTemplates().find((t) => t.id === id) ?? null;
}

function customContent(t: ResumeTemplate): string {
  const ext = t.engine === 'latex' ? 'tex' : 'css';
  for (const dir of [customDir(), legacyDir()]) {
    const f = path.join(dir, `${t.id}.${ext}`);
    if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
  }
  throw new BadTemplate(`模板 ${t.id} 的文件不见了。重新导入一次。`);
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
 * 还没落盘的模板正文直接排。导入前试排用它 ——
 * 和落盘之后走的是同一条路，所以试排的结果就是之后预览的结果。
 */
export function renderUnsaved(
  input: Pick<CustomTemplateInput, 'engine' | 'content'>,
  doc: ResumeDoc,
): string {
  return input.engine === 'latex' ? fillCustomLatex(input.content, doc) : renderHtmlDoc(doc, input.content);
}

/**
 * 用户导入的 .tex 里填占位符。
 *
 * 刻意只支持五个占位符，不做通用模板语言：一个能表达任意逻辑的模板引擎
 * 就是一个能绕开闸门的执行环境。正文由我们生成，模板只决定它放在哪、
 * 周围长什么样。
 *
 * 替换一律用函数而不是字符串：`String.replace` 的替换串里 `$'` `$&` 有含义，
 * 一条写着「$'」的要点会把模板的后半截复制进简历。
 */
function fillCustomLatex(source: string, doc: ResumeDoc): string {
  const contacts = doc.contacts.map((c) => texOf(c.value)).join(' \\textperiodcentered{} ');
  const live = source.split('\n').map((l) => l.replace(/(^|[^\\])%.*$/, '$1')).join('\n');
  const shim = customPreamble({ fonts: !/\\setCJK(main|sans)font|fontset\s*=/.test(live) });
  let shimmed = false;
  // 逐行只动注释之前的那一段。注释里的 `{{body}}` 也替换的话，正文第一行留在注释里，
  // 其余几行就成了活代码 —— 正文印两遍；注释里提到的 \begin{document} 也不是插导言的位置
  return source
    .split('\n')
    .map((line) => {
      const cut = /(^|[^\\])%/.exec(line);
      const at = cut ? cut.index + cut[1]!.length : line.length;
      let code = line.slice(0, at);
      if (!shimmed && code.includes('\\begin{document}')) {
        const i = code.indexOf('\\begin{document}');
        code = code.slice(0, i) + shim + code.slice(i);
        shimmed = true;
      }
      code = code
        .replace(/\{\{name\}\}/g, () => texOf(doc.name))
        .replace(/\{\{role\}\}/g, () => texOf(doc.targetRole ?? ''))
        .replace(/\{\{contacts\}\}/g, () => contacts)
        .replace(/\{\{summary\}\}/g, () => (doc.summary ? texOf(doc.summary.text) : ''))
        .replace(/\{\{body\}\}/g, () => renderLatexBody(doc));
      return code + line.slice(at);
    })
    .join('\n');
}

export { HTML_THEMES, LATEX_STYLES };
