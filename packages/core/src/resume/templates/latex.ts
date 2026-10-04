import { splitPlaceholders, type ResumeBullet, type ResumeDoc } from '../doc.js';

/**
 * LaTeX 模板。
 *
 * ## 为什么转义是这个文件里最重要的三十行
 *
 * 简历要点里天天出现 `50%`、`A&B`、`user_id`、`C#`。这些在 LaTeX 里
 * 全是活字符，而它们坏掉的方式不一样：
 *
 *   - `%` 是注释符。`吞吐提升 50% 且延迟下降` 编译出来是「吞吐提升 50」，
 *     后半句人间蒸发，编译器一声不吭。
 *   - `&` 在表格外是错误（会报错，至少你知道）。
 *   - `_` 变成下标：`user_id` 印成 `userid` 的 i 是下标。
 *   - `\` 开头被当成命令，通常报一个跟真实原因毫无关系的错。
 *
 * 第一种是最坏的：它不报错、不留痕，只是让一份要发出去的简历少了半句话。
 * 所以这里逐字符转义，而不是「常见的几个 replace 一下」。
 *
 * ## 为什么不拷贝现成的 .cls
 *
 * 那些 `.cls` 各自绑着自己的数据模型和一套宏，拿过来仍然要重写成
 * 吃我们 `ResumeDoc` 的形状 —— 那时候留下的已经不是原文件，
 * 而是一个既要背许可义务、又会随上游漂移的复制品。
 * 版式取舍本身不受版权保护，所以这里重写，并在 `index.ts` 里注明参考来源。
 */

/**
 * LaTeX 里的活字符。
 *
 * 必须单遍扫描，不能顺序 replace。 顺序做法有一个很隐蔽的坑：
 * `\` 要换成 `\textbackslash{}`，而这个替换结果里带着 `{` 和 `}`，
 * 后面那两条规则会把它们再转义一次，最后得到 `\textbackslash\{\}` ——
 * 印出来是字面的 `\{}`，不是反斜杠。写这个文件时我就踩了一次，
 * 测试当场逮到；改成查表单遍扫描，每个输入字符只被处理一次。
 */
const TEX_MAP: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  '^': '\\textasciicircum{}',
  _: '\\_',
  '~': '\\textasciitilde{}',
  '%': '\\%',
};

export function tex(s: string): string {
  let out = '';
  for (const ch of s) out += TEX_MAP[ch] ?? ch;
  return out;
}

/** URL 进 \href 时规则不同：花括号和 % 仍要处理，但不能变成 \textbackslash。 */
export function texUrl(s: string): string {
  return s.replace(/([\\{}%#])/g, '\\$1');
}

function bulletTex(b: ResumeBullet): string {
  // 待补占位符标黄底。和 HTML 那边同一个意思：它是「这份还不能发」的信号。
  // 切分在 doc.ts 里做，这里只负责包 —— 各认各的正则必然有漏认的那一份。
  return splitPlaceholders(b)
    .map((p) => (p.placeholder ? `\\todoph{${tex(p.text)}}` : tex(p.text)))
    .join('');
}

export interface LatexStyle {
  /** 纸张与页边距 */
  geometry: string;
  /** 正文字号 */
  fontSize: string;
  /** 小节标题的排法 */
  sectionFormat: string;
  /** 主色 */
  accent: string;
  /** 抬头区 */
  head: (doc: ResumeDoc) => string;
  /** 双栏（左窄右宽） */
  twoColumn?: boolean;
  /** 用衬线中文（宋体一类）。正式风格用，其余用黑体一类 */
  serif?: boolean;
  extraPreamble?: string;
}

function contactsLine(doc: ResumeDoc, sep = ' \\textperiodcentered{} '): string {
  return doc.contacts.map((c) => tex(c.value)).join(sep);
}

export const LATEX_STYLES: Record<string, LatexStyle> = {
  // 双栏。左窄右宽，Deedy 的经典排法：教育和技能钉在左边，经历在右边。
  deedy: {
    geometry: 'top=1.4cm,bottom=1.2cm,left=1.3cm,right=1.3cm',
    fontSize: '10pt',
    accent: '0,0.35,0.55',
    sectionFormat:
      '\\titleformat{\\section}{\\large\\bfseries\\color{accent}}{}{0em}{}[\\vspace{-0.6em}\\rule{\\linewidth}{0.6pt}]',
    twoColumn: true,
    head: (d) =>
      `{\\Huge\\bfseries ${tex(d.name)}}` +
      (d.targetRole ? `\\quad{\\large\\color{accent}${tex(d.targetRole)}}` : '') +
      `\\\\[0.35em]\n{\\small\\color{muted}${contactsLine(d)}}\\\\[0.2em]\n` +
      `\\rule{\\linewidth}{1pt}\\vspace{0.6em}`,
  },

  // 单栏，小节标题左边一条竖色条。billryan 那份的骨架。
  bar: {
    geometry: 'top=1.5cm,bottom=1.3cm,left=1.5cm,right=1.5cm',
    fontSize: '10.5pt',
    accent: '0.12,0.32,0.47',
    sectionFormat:
      '\\titleformat{\\section}{\\large\\bfseries\\color{accent}}' +
      '{\\color{accent}\\rule[-0.12em]{3pt}{1em}\\hspace{0.5em}}{0em}{}',
    head: (d) =>
      `\\begin{center}{\\Huge\\bfseries ${tex(d.name)}}\\\\[0.3em]` +
      (d.targetRole ? `{\\large\\color{accent}${tex(d.targetRole)}}\\\\[0.3em]` : '') +
      `{\\small\\color{muted}${contactsLine(d)}}\\end{center}\\vspace{0.3em}`,
  },

  // 中式传统：居中姓名，衬线小标题，全横线分隔。投国企和传统行业不出错。
  formal: {
    geometry: 'top=1.6cm,bottom=1.4cm,left=1.8cm,right=1.8cm',
    fontSize: '11pt',
    accent: '0.1,0.1,0.1',
    sectionFormat:
      '\\titleformat{\\section}{\\large\\bfseries}{}{0em}{}[\\vspace{-0.5em}\\rule{\\linewidth}{0.8pt}]',
    serif: true,
    head: (d) =>
      `\\begin{center}{\\huge\\bfseries ${tex(d.name)}}\\\\[0.5em]` +
      (d.targetRole ? `{\\normalsize 应聘岗位：${tex(d.targetRole)}}\\\\[0.35em]` : '') +
      `{\\small ${contactsLine(d, ' \\quad ')}}\\end{center}\\vspace{0.4em}`,
  },

  // 无色，只靠字重、字距和留白。小标题用字母间距拉开。
  plain: {
    geometry: 'top=1.7cm,bottom=1.5cm,left=1.7cm,right=1.7cm',
    fontSize: '10pt',
    accent: '0.15,0.15,0.15',
    sectionFormat:
      '\\titleformat{\\section}{\\normalsize\\bfseries\\MakeUppercase}{}{0em}{}[\\vspace{-0.7em}\\rule{\\linewidth}{0.4pt}]',
    head: (d) =>
      `{\\LARGE\\bfseries ${tex(d.name)}}` +
      (d.targetRole ? `\\hfill{\\normalsize ${tex(d.targetRole)}}` : '') +
      `\\\\[0.4em]{\\footnotesize ${contactsLine(d)}}\\\\[0.3em]\\rule{\\linewidth}{0.4pt}\\vspace{0.4em}`,
  },

  // 高密度单页。行距和页边距都压到还能读的下限 ——
  // 国内 HR 平均看一份简历十几秒，能一页说完就别让人翻页。
  dense: {
    geometry: 'top=1.1cm,bottom=1cm,left=1.2cm,right=1.2cm',
    fontSize: '9.5pt',
    accent: '0.14,0.25,0.37',
    sectionFormat:
      '\\titleformat{\\section}{\\normalsize\\bfseries\\color{accent}}{}{0em}{}' +
      '[\\vspace{-0.75em}\\rule{\\linewidth}{0.5pt}]\n' +
      '\\titlespacing*{\\section}{0pt}{1.1ex}{0.5ex}',
    head: (d) =>
      `{\\Large\\bfseries ${tex(d.name)}}` +
      (d.targetRole ? `\\quad{\\small\\color{muted}${tex(d.targetRole)}}` : '') +
      `\\hfill{\\scriptsize\\color{muted}${contactsLine(d)}}\\\\[0.15em]` +
      `\\rule{\\linewidth}{0.8pt}\\vspace{0.2em}`,
  },
};

function entriesTex(doc: ResumeDoc, only?: (title: string) => boolean): string {
  return doc.sections
    .filter((s) => (only ? only(s.title) : true))
    .map((s) => {
      const body =
        s.entries
          .map((e) => {
            const head =
              `\\entryhead{${tex(e.what)}}{${tex(e.when)}}` +
              (e.sub ? `\n\\entrysub{${tex(e.sub)}}` : '');
            const items = e.bullets.length
              ? `\n\\begin{rbullets}\n${e.bullets.map((b) => `\\item ${bulletTex(b)}`).join('\n')}\n\\end{rbullets}`
              : '';
            return `${head}${items}`;
          })
          .join('\n\\vspace{0.35em}\n') +
        (s.bullets.length
          ? `\n\\begin{rbullets}\n${s.bullets.map((b) => `\\item ${bulletTex(b)}`).join('\n')}\n\\end{rbullets}`
          : '');
      return `\\section*{${tex(s.title)}}\n${body}`;
    })
    .join('\n\n');
}

/**
 * 中文字体链。这三十行是为了让 PDF 能被机器读出来。
 *
 * ctex 在 macOS 上的默认搭配是「正文 STSong + 加粗 STHeiti」，而 STHeiti
 * 是老字体，XeTeX 建不出它的 ToUnicode CMap（tectonic 会警告
 * `Creating ToUnicode CMap failed`）。后果：PDF 看着完全正常，
 * 但 `pdftotext` 提取出来的加粗中文是乱码 —— 姓名、每一个小标题、
 * 每一个公司名，全是乱码。
 *
 * 这件事的代价不在观感上：ATS 读的就是提取出来的文本。一份名字提不出来的
 * 简历，在关键词筛选那一关直接消失，而你永远不会知道原因 ——
 * 你手里那份看起来好好的。
 *
 * 所以这里按可用性挑一套真正有粗体、且能建出 ToUnicode 的字体，
 * 挑不到才退回 ctex 默认。`\IfFontExistsTF` 来自 fontspec，
 * 在三个平台上都能用，所以这条链是可移植的。
 */
export function fontChain(serif: boolean): string {
  // 每一项：[字体名, 粗体名]。顺序 = 优先级。
  const mac = serif
    ? [['Songti SC', 'Songti SC Bold'], ['STSong', '']]
    : [['PingFang SC', 'PingFang SC Semibold'], ['Heiti SC', 'Heiti SC Medium']];
  const linux = serif
    ? [['Noto Serif CJK SC', 'Noto Serif CJK SC Bold'], ['Source Han Serif SC', 'Source Han Serif SC Bold']]
    : [['Noto Sans CJK SC', 'Noto Sans CJK SC Bold'], ['Source Han Sans SC', 'Source Han Sans SC Bold']];
  const win = serif
    ? [['SimSun', 'SimHei']]
    : [['Microsoft YaHei', 'Microsoft YaHei Bold']];

  const chain = [...mac, ...linux, ...win];
  // 从最后一项往前包，构成嵌套的 if-else
  // 兜底是 \relax（什么也不做）= 用 ctex 的默认字体。此时加粗中文可能
  // 提取成乱码，但至少编得出来 —— 编不出来比提取不了更糟。
  //
  // 不要把这段说明写进生成的 .tex。 行中的 `%` 会吃掉本行剩余内容，
  // 包括后面那一串闭合花括号；上一版就是这么写的，能编译纯属下一行
  // 恰好也是注释。生成的代码里不该有散文。
  let expr = '\\relax';
  for (const [name, bold] of [...chain].reverse()) {
    // AutoFakeBold 兜底：字体没有真粗体时，用同一个字体加粗描边，
    // 这样 ToUnicode 仍然来自那个能提取的常规字体
    const opt = bold ? `[BoldFont={${bold}}]` : '[AutoFakeBold=2.5]';
    expr = `\\IfFontExistsTF{${name}}{\\setCJKmainfont{${name}}${opt}}{${expr}}`;
  }
  return expr;
}

/** 待补占位符在 LaTeX 里的画法。内置模板和导入模板共用这一份 */
const TODO_TEX = '\\colorbox{todobg}{\\textcolor{todofg}{#1}}';

/**
 * 导入的 .tex 用 `{{body}}` 接正文：只有小节，不含导言区和抬头。
 *
 * 正文前后包一个组，组里把 `\todoph` 重新定义成我们的样子。放在这里而不是导言区，
 * 是因为导言区之后模板还有 `\AtBeginDocument` 能改它 —— 待补占位符是「这份还不能发」
 * 的信号，模板能决定它周围长什么样，不能把它定义成空的。
 */
export function renderLatexBody(doc: ResumeDoc): string {
  return `\\begingroup\n\\def\\todoph#1{${TODO_TEX}}\n${entriesTex(doc)}\n\\endgroup`;
}

/**
 * 插在导入模板的 `\begin{document}` 前面：正文要用的宏，模板没定义的给个默认。
 *
 * 用 `\providecommand` / `\providecolor`：模板自己定义过的照用模板的 ——
 * 条目标题怎么排是版式，归模板。只有颜色包是硬要的，占位符的黄底要靠它画。
 * 不写注释：生成的代码里一个散落的 `%` 就能吃掉后半行（见 fontChain 那段）。
 *
 * 模板没自己挑中文字体时，套上和内置模板同一条字体链。不套的话 ctex 在 macOS 上
 * 默认的粗体（STHeiti）提不出文字：小节标题、公司名在 ATS 眼里全是乱码 ——
 * 导入的模板第一次真编译就撞上了这个。
 */
export function customPreamble(opts: { fonts: boolean }): string {
  return CUSTOM_PREAMBLE + (opts.fonts ? `${fontChain(false)}\n` : '');
}

const CUSTOM_PREAMBLE = [
  '\\makeatletter',
  '\\@ifpackageloaded{xcolor}{}{\\usepackage{xcolor}}',
  '\\makeatother',
  '\\providecolor{accent}{rgb}{0.12,0.32,0.47}',
  '\\providecolor{muted}{rgb}{0.38,0.42,0.47}',
  '\\providecolor{todobg}{rgb}{1,0.953,0.804}',
  '\\providecolor{todofg}{rgb}{0.54,0.35,0}',
  '\\providecommand{\\entryhead}[2]{\\noindent\\textbf{#1}\\hfill{\\small\\color{muted}#2}\\par}',
  '\\providecommand{\\entrysub}[1]{\\noindent{\\small\\color{muted}#1}\\par\\vspace{0.15em}}',
  '\\makeatletter',
  '\\@ifundefined{rbullets}{\\newenvironment{rbullets}{\\begin{itemize}\\setlength{\\itemsep}{0.12em}\\setlength{\\parsep}{0pt}}{\\end{itemize}}}{}',
  '\\makeatother',
  '',
].join('\n');

/** 左栏放哪些小节。双栏版式里教育和证书靠边，经历占主栏。 */
const SIDE_SECTIONS = new Set(['教育经历', '证书与语言']);

export function renderLatex(doc: ResumeDoc, styleId: string): string {
  const st = LATEX_STYLES[styleId] ?? LATEX_STYLES.bar!;

  const body = st.twoColumn
    ? `\\noindent\\begin{minipage}[t]{0.34\\linewidth}\n` +
      entriesTex(doc, (t) => SIDE_SECTIONS.has(t)) +
      `\n\\end{minipage}\\hfill\n\\begin{minipage}[t]{0.62\\linewidth}\n` +
      entriesTex(doc, (t) => !SIDE_SECTIONS.has(t)) +
      `\n\\end{minipage}`
    : entriesTex(doc);

  const summary = doc.summary
    ? `\\section*{个人概述}\n${bulletTex(doc.summary)}\n\n`
    : '';

  return `% 由 assit 生成。用 XeLaTeX 编译（中文需要 ctex + XeLaTeX，pdflatex 不行）。
\\documentclass[UTF8,${st.fontSize}]{ctexart}
\\usepackage[${st.geometry}]{geometry}
\\usepackage{xcolor}
\\usepackage{enumitem}
\\usepackage{titlesec}
\\usepackage[hidelinks]{hyperref}
\\definecolor{accent}{rgb}{${st.accent}}
\\definecolor{muted}{rgb}{0.38,0.42,0.47}
\\definecolor{todobg}{rgb}{1,0.953,0.804}
\\definecolor{todofg}{rgb}{0.54,0.35,0}
${st.sectionFormat}
${fontChain(Boolean(st.serif))}
${st.extraPreamble ?? ''}
\\pagestyle{empty}
\\setlength{\\parindent}{0pt}
\\setlist[itemize]{leftmargin=1.4em,itemsep=0.12em,topsep=0.25em,parsep=0pt}
\\newlist{rbullets}{itemize}{1}
\\setlist[rbullets]{label=\\textbullet,leftmargin=1.4em,itemsep=0.12em,topsep=0.25em,parsep=0pt}
% 一个条目的标题行：左边是什么，右边是什么时候
\\newcommand{\\entryhead}[2]{\\noindent\\textbf{#1}\\hfill{\\small\\color{muted}#2}\\par}
\\newcommand{\\entrysub}[1]{\\noindent{\\small\\color{muted}#1}\\par\\vspace{0.15em}}
% 待补占位符。和 HTML 那边同一个意思：它是「这份还不能发出去」的信号，
% 印成和正文一样就等于没有信号。
\\newcommand{\\todoph}[1]{${TODO_TEX}}
\\begin{document}
${st.head(doc)}

${summary}${body}
\\end{document}
`;
}
