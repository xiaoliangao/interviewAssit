import { LEVEL_FORBIDDEN_TERMS } from '@assit/contract';

/**
 * 导入模板的校验。
 *
 * 模板只管排版 —— 这句话要落成规则，不然它只是一句愿望。诚实性闸门
 * （DESIGN §13.7）管的是「喂给模板的正文」：越级用词、没出处的数字、
 * 待补占位符。可模板自己也能往纸上印字，而它印的字不经过任何一道闸门，
 * 对每一条经历都一样生效 —— 一句 `.r-bullet::before{content:"主导："}`
 * 就把所有「参与」都升了级，而账本、对照表、生成回执里一个字都看不出来。
 *
 * 所以这里挡的是「模板往纸上加字」和「模板藏起占位符」这两类，
 * 其余的外观自由一概不管。
 */

/** CSS 里的转义（`\4E3B ` / `\"`）先还原再查，否则 `content:"\4E3B\5BFC"` 就是「主导」 */
function unescapeCss(s: string): string {
  return s.replace(/\\([0-9a-fA-F]{1,6})\s?|\\([^\n0-9a-fA-F])/g, (_m, hex: string | undefined, ch: string | undefined) => {
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '�';
    }
    return ch ?? '';
  });
}

/**
 * 字符串里可以有字母数字的那几个属性：它们的字符串是名字，不会印到纸上。
 * 其余属性里的字符串（`content`、`quotes`、`list-style-type`、
 * `-webkit-hyphenate-character`、`text-emphasis-style` …）都会被画出来 ——
 * 用白名单而不是黑名单，是因为会画字的属性还在一个个地加。
 */
const STRING_NAMES_OK = new Set([
  'font-family', 'font', 'src', 'grid-template-areas', 'grid-template', 'grid',
  'font-feature-settings', 'font-variation-settings', 'font-language-override',
  'font-palette', 'page',
]);

/** 只有标点、符号和空白。分隔用的「·」「|」「—」都在这里面 */
const SEPARATOR_ONLY = /^[\p{P}\p{S}\p{Z}\s]*$/u;

interface Segment {
  /** `{` 之前的选择器 / @ 规则，或 `;` `}` 之前的一条声明 */
  text: string;
  strings: string[];
  kind: 'prelude' | 'decl';
}

/** 很小的扫描器：只为认出「哪段是选择器、哪段是声明、声明里有哪些字符串」 */
function segments(css: string): Segment[] {
  const out: Segment[] = [];
  let buf = '';
  let strings: string[] = [];
  for (let i = 0; i < css.length; i++) {
    const c = css[i]!;
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < css.length && css[j] !== c && css[j] !== '\n') {
        if (css[j] === '\\' && j + 1 < css.length) {
          s += css.slice(j, j + 2);
          j += 2;
          continue;
        }
        s += css[j];
        j++;
      }
      strings.push(unescapeCss(s));
      buf += '""';
      i = j;
      continue;
    }
    if (c === '{' || c === ';' || c === '}') {
      if (buf.trim()) out.push({ text: buf.trim(), strings, kind: c === '{' ? 'prelude' : 'decl' });
      buf = '';
      strings = [];
      continue;
    }
    buf += c;
  }
  if (buf.trim()) out.push({ text: buf.trim(), strings, kind: 'decl' });
  return out;
}

/** 返回全部问题，不在第一条就停 —— 改一处、导一次、再报下一处，那是在折磨人 */
export function checkCss(raw: string): string[] {
  const problems: string[] = [];
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const plain = unescapeCss(css);

  if (!css.trim()) return ['模板内容是空的。'];

  // CSS 被原样放进 <style>。出现 `</style>` 就等于能往简历里写任意 HTML ——
  // 而简历是在一个真实的浏览器里排的。CSS 本身用不到 `<`
  if (plain.includes('<')) {
    problems.push(
      /<\s*script/i.test(plain)
        ? 'HTML 模板导入的是 CSS，不是 HTML 文件。检测到 <script>，拒绝导入。'
        : 'CSS 中出现了「<」，可能选择了 HTML 文件。请只导入样式部分。',
    );
  }
  if (/@import\b/i.test(plain)) problems.push('不支持 @import：排版时不读取外部资源。');
  if (/@counter-style\b/i.test(plain)) problems.push('不支持 @counter-style：它可以在每一条前插入任意文字。');
  for (const m of plain.matchAll(/url\(\s*(['"]?)([^'")]*)/gi)) {
    if (!/^data:/i.test(m[2]!.trim())) {
      problems.push(`url(${m[2]!.slice(0, 40)}…) 引用了外部文件。仅支持内嵌的 data: 地址。`);
      break;
    }
  }
  if (/expression\s*\(|javascript:|-moz-binding|\bbehavior\s*:/i.test(plain)) {
    problems.push('包含可执行脚本，已拒绝导入。');
  }
  // 占位符的样子是闸门的一部分：它是「这份还不能发」的信号。
  // `:has()` 能按「里面有没有占位符」挑出整条要点藏起来，所以一起挡
  if (/r-todo/.test(plain)) {
    problems.push('不能为 .r-todo 设置样式：待补充占位符的样式由系统控制。');
  }
  if (/:has\s*\(/i.test(plain)) {
    problems.push('不支持 :has()：它可以隐藏含待补充占位符的条目。');
  }

  let added = false;
  let counted = false;
  for (const seg of segments(css)) {
    if (seg.kind !== 'decl') continue;
    const colon = seg.text.indexOf(':');
    if (colon === -1) continue;
    const prop = unescapeCss(seg.text.slice(0, colon)).trim().toLowerCase().replace(/^-(webkit|moz|ms|o)-/, '');
    const value = unescapeCss(seg.text.slice(colon + 1)).toLowerCase();
    if (!added && !STRING_NAMES_OK.has(prop)) {
      const bad = seg.strings.find((s) => !SEPARATOR_ONLY.test(s));
      if (bad !== undefined) {
        problems.push(
          `${prop} 中包含文字「${bad.slice(0, 20)}」。模板只负责排版，不能向简历添加文字。` +
            '分隔用的标点（· | —）可以使用。',
        );
        added = true;
      }
    }
    if (!counted && prop === 'content' && /\b(counters?|attr)\s*\(/.test(value)) {
      // 计数器印的是数字：`counter-reset:x 30` 加上 `content:counter(x)"%"`
      // 就是一个凭空出现的「30%」
      problems.push('content 中不能使用 counter() / attr()：它们会在简历上印出原文没有的数字或文字。');
      counted = true;
    }
  }

  if (!/\.(resume|r-[a-z-]+)\b/.test(plain)) {
    problems.push(
      '这段 CSS 没有用到任何简历类名，导入后与默认样式没有区别。支持的类名：' +
        '.resume .r-head .r-name .r-role .r-contacts .r-contact .r-summary .r-section ' +
        '.r-section-title .r-entry .r-entry-head .r-what .r-when .r-sub .r-bullets .r-bullet',
    );
  }
  return problems;
}

/** LaTeX 模板里认得的占位符。刻意只有这五个 —— 能表达任意逻辑的模板语言就是一个绕开闸门的执行环境 */
export const LATEX_PLACEHOLDERS = ['name', 'role', 'contacts', 'summary', 'body'] as const;

/**
 * 模板自带的文字里不许出现的词：各个责任等级的禁用词取并集。
 *
 * 取并集而不是按等级：模板里的字对每一条经历都一样印，
 * 它面对的就是最严的那一档（「参与」）。
 */
function levelTerms(): string[] {
  return [...new Set(Object.values(LEVEL_FORBIDDEN_TERMS).flat().map((t) => t.trim()))].filter(Boolean);
}

/** 去掉注释和控制序列名，剩下的才是「会被印出来的候选」 */
function latexText(src: string): string {
  return src
    .split('\n')
    .map((l) => l.replace(/(^|[^\\])%.*$/, '$1'))
    .join('\n')
    .replace(/\\[a-zA-Z@]+/g, ' ');
}

export function checkLatex(src: string): string[] {
  if (!src.trim()) return ['模板内容是空的。'];
  const problems: string[] = [];
  const code = src
    .split('\n')
    .map((l) => l.replace(/(^|[^\\])%.*$/, '$1'))
    .join('\n');

  if (!/\\documentclass/.test(code)) problems.push('LaTeX 模板须为完整文档（缺少 \\documentclass）。');
  const begin = code.indexOf('\\begin{document}');
  const end = code.lastIndexOf('\\end{document}');
  if (begin === -1 || end === -1) problems.push('缺少 \\begin{document} 或 \\end{document}。');

  const all = LATEX_PLACEHOLDERS.map((p) => `{{${p}}}`).join(' ');
  const bodies = [...code.matchAll(/\{\{body\}\}/g)].map((m) => m.index!);
  if (bodies.length === 0) {
    problems.push(`模板中缺少 {{body}}（正文插入位置）。可用的占位符：${all}`);
  } else if (bodies.length > 1) {
    problems.push('{{body}} 只能出现一次。');
  } else if (begin !== -1 && end !== -1 && (bodies[0]! < begin || bodies[0]! > end)) {
    problems.push('{{body}} 须位于 \\begin{document} 和 \\end{document} 之间。');
  }
  const unknown = [...new Set([...code.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]!))].filter(
    (n) => !(LATEX_PLACEHOLDERS as readonly string[]).includes(n),
  );
  if (unknown.length > 0) {
    // 认不得的占位符会原样印出来 —— 一个拼错的 {{nmae}} 就是简历抬头上的一行怪字
    problems.push(`无法识别的占位符：${unknown.map((n) => `{{${n}}}`).join(' ')}。可用的占位符：${all}`);
  }

  // 小节标题（工作经历、教育经历…）是中文的。不加中文支持，
  // XeTeX 照样编得出 PDF，只是那些字变成空白 —— 编译器只给一行警告
  if (!/\\documentclass(\[[^\]]*\])?\{ctex|\\usepackage(\[[^\]]*\])?\{[^}]*\b(ctex|xeCJK)\b/.test(code)) {
    problems.push(
      '模板未加载中文支持，中文小节标题将显示为空白。' +
        '请将文档类改为 ctexart，或添加 \\usepackage{xeCJK}。',
    );
  }
  if (/\\write18|\\immediate\s*\\write|\\openout|\\ShellEscape/.test(code)) {
    problems.push('包含执行命令或写文件的写法（如 \\write18），已拒绝导入。');
  }

  const text = latexText(src);
  const lower = text.toLowerCase();
  const hit = levelTerms().find((t) =>
    /[a-z]/i.test(t)
      ? new RegExp(`(^|[^a-z])${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z])`).test(lower)
      : text.includes(t),
  );
  if (hit) {
    // 下载来的模板多半还留着原作者的示例内容。那几行会原样印进你的每一份简历
    problems.push(
      `模板中包含文字「${hit}」。模板中的文字会出现在每一份简历上，与经历要点的参与程度无关。` +
        '请删除后再导入。',
    );
  }
  return problems;
}
