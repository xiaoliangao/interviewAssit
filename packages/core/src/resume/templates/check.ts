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
        : 'CSS 里出现了「<」。这多半是一个 HTML 文件 —— 这里要的只是它的样式部分。',
    );
  }
  if (/@import\b/i.test(plain)) problems.push('不能用 @import：排简历的时候不该去网上或别处取东西。');
  if (/@counter-style\b/i.test(plain)) problems.push('不能用 @counter-style：它能把任意文字当成编号印到每一条前面。');
  for (const m of plain.matchAll(/url\(\s*(['"]?)([^'")]*)/gi)) {
    if (!/^data:/i.test(m[2]!.trim())) {
      problems.push(`url(${m[2]!.slice(0, 40)}…) 指向外面的文件。只认内嵌的 data: —— 排版时不出机器，也不读别处的文件。`);
      break;
    }
  }
  if (/expression\s*\(|javascript:|-moz-binding|\bbehavior\s*:/i.test(plain)) {
    problems.push('里面有能执行脚本的写法，拒绝导入。');
  }
  // 占位符的样子是闸门的一部分：它是「这份还不能发」的信号。
  // `:has()` 能按「里面有没有占位符」挑出整条要点藏起来，所以一起挡
  if (/r-todo/.test(plain)) {
    problems.push('不能给 .r-todo 写样式：待补占位符必须显眼，它的样子不归模板管。');
  }
  if (/:has\s*\(/i.test(plain)) {
    problems.push('不能用 :has()：它能按「里面有没有待补占位符」挑出整条要点藏起来。');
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
          `${prop} 里写着「${bad.slice(0, 20)}」。模板只管排版，不能往简历上加字 —— ` +
            '加上去的字对每一条经历都生效，却不经过任何一道闸门。分隔用的标点（· | —）可以。',
        );
        added = true;
      }
    }
    if (!counted && prop === 'content' && /\b(counters?|attr)\s*\(/.test(value)) {
      // 计数器印的是数字：`counter-reset:x 30` 加上 `content:counter(x)"%"`
      // 就是一个凭空出现的「30%」
      problems.push('content 里不能用 counter() / attr()：它们会往纸上印出简历内容里没有的数字或文字。');
      counted = true;
    }
  }

  if (!/\.(resume|r-[a-z-]+)\b/.test(plain)) {
    problems.push(
      '这段 CSS 一个简历的类名都没用到，导进来和默认的样子没有区别。认的类名有：' +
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

  if (!/\\documentclass/.test(code)) problems.push('LaTeX 模板要是一份完整文档（缺 \\documentclass）。');
  const begin = code.indexOf('\\begin{document}');
  const end = code.lastIndexOf('\\end{document}');
  if (begin === -1 || end === -1) problems.push('缺 \\begin{document} 或 \\end{document}。');

  const all = LATEX_PLACEHOLDERS.map((p) => `{{${p}}}`).join(' ');
  const bodies = [...code.matchAll(/\{\{body\}\}/g)].map((m) => m.index!);
  if (bodies.length === 0) {
    problems.push(`模板里没有 {{body}} —— 正文会插在这个位置。可用的占位符：${all}`);
  } else if (bodies.length > 1) {
    problems.push('{{body}} 出现了不止一次。正文只该印一遍 —— 重复出现会让 HR 以为你在凑字数。');
  } else if (begin !== -1 && end !== -1 && (bodies[0]! < begin || bodies[0]! > end)) {
    problems.push('{{body}} 要放在 \\begin{document} 和 \\end{document} 之间。');
  }
  const unknown = [...new Set([...code.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]!))].filter(
    (n) => !(LATEX_PLACEHOLDERS as readonly string[]).includes(n),
  );
  if (unknown.length > 0) {
    // 认不得的占位符会原样印出来 —— 一个拼错的 {{nmae}} 就是简历抬头上的一行怪字
    problems.push(`认不得的占位符：${unknown.map((n) => `{{${n}}}`).join(' ')}。可用的只有：${all}`);
  }

  // 小节标题（工作经历、教育经历…）是中文的。不加中文支持，
  // XeTeX 照样编得出 PDF，只是那些字变成空白 —— 编译器只给一行警告
  if (!/\\documentclass(\[[^\]]*\])?\{ctex|\\usepackage(\[[^\]]*\])?\{[^}]*\b(ctex|xeCJK)\b/.test(code)) {
    problems.push(
      '模板没有加载中文支持。小节标题是中文的，不加的话会印成空白：' +
        '把文档类换成 ctexart，或者加 \\usepackage{xeCJK}。',
    );
  }
  if (/\\write18|\\immediate\s*\\write|\\openout|\\ShellEscape/.test(code)) {
    problems.push('模板里有执行命令或写文件的写法（\\write18 一类），拒绝导入。');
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
      `模板里自带「${hit}」。模板里的字会印进每一份简历，不管那条经历在账本里是什么责任等级。` +
        '多半是原作者留下的示例内容 —— 删掉再导入。',
    );
  }
  return problems;
}
