import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Profile } from '@assit/contract';
import {
  BUILTIN_TEMPLATES,
  compileLatex,
  probeLatex,
  BadTemplate,
  buildDoc,
  findPlaceholders,
  importTemplate,
  removeTemplate,
  renderTemplateHtml,
  renderTemplateLatex,
  splitPlaceholders,
  tex,
} from '../packages/core/src/index.js';

/**
 * 模板层的测试。重点只有两处，其余都是附带：
 *
 *   1. **LaTeX 转义。** 一个没转义的 `%` 会把整行后半截吃掉，
 *      而且编译不报错 —— 最终 PDF 里那句话少一半，没有任何迹象。
 *   2. **待补占位符必须活着穿过每一个模板。** 它是「这份还不能发出去」
 *      的唯一信号，任何一套模板把它吃掉，都等于让一份没写完的简历出门。
 */

function profile(): Profile {
  return {
    version: 'v1',
    fields: {
      'name.zh': '张三',
      phone: '13800000000',
      email: 'a@b.com',
      city: '杭州',
      github: 'https://github.com/x',
    },
    records: {
      education: [
        {
          school: '某某大学',
          degree: '本科',
          major: '计算机科学与技术',
          start_at: '2016-09',
          end_at: '2020-06',
          is_statutory: true,
        },
      ],
      employment: [
        {
          company: '某某科技',
          title: '后端工程师',
          department: '交易',
          city: '杭州',
          start_at: '2020-07',
          end_at: '2023-08',
          is_current: false,
          kind: '工作',
        },
        {
          company: '某某实习公司',
          title: '后端实习生',
          department: '',
          city: '上海',
          start_at: '2019-06',
          end_at: '2019-09',
          is_current: false,
          kind: '实习',
        },
      ],
      certificate: [],
      language: [],
    },
    preferences: {},
  } as unknown as Profile;
}

const bullets = [
  { section: '某某科技', text: '重构库存扣减链路，P99 从 800ms 降到 120ms', claimId: 'c1' },
  { section: '某某科技', text: '缓存命中率提升 50%，涉及 user_id 与 order&item 两张表', claimId: 'c2' },
  { section: '开源项目', text: '实现了一个 C# 解析器，【请写清楚哪部分是你做的】', claimId: 'c3' },
];

const doc = (): ReturnType<typeof buildDoc> =>
  buildDoc({ profile: profile(), bullets: bullets as never, targetRole: '后端开发' });

describe('LaTeX 转义：一个 % 能让半句话人间蒸发', () => {
  it('百分号被转义 —— 不转义的话它是注释符，后面整行没了', () => {
    expect(tex('提升 50% 且延迟下降')).toBe('提升 50\\% 且延迟下降');
  });

  it('下划线、& 、# 、$ 都转义', () => {
    expect(tex('user_id')).toBe('user\\_id');
    expect(tex('order&item')).toBe('order\\&item');
    expect(tex('C#')).toBe('C\\#');
    expect(tex('$100')).toBe('\\$100');
  });

  it('反斜杠先换 —— 顺序错了会把后面换出来的反斜杠再换一遍', () => {
    expect(tex('a\\b')).toBe('a\\textbackslash{}b');
    // 换完之后结果里的 \textbackslash 自己不能再被 { } 规则破坏
    expect(tex('a\\b')).not.toContain('\\\\{');
  });

  it('花括号转义，不会把正文变成 LaTeX 分组', () => {
    expect(tex('{"k":1}')).toBe('\\{"k":1\\}');
  });

  it('中文原样通过', () => {
    expect(tex('重构库存扣减链路')).toBe('重构库存扣减链路');
  });

  it('真实 bullet 里的活字符全部在 .tex 里被转义', () => {
    const src = renderTemplateLatex(doc(), 'tex-bar');
    // 正文里不该出现任何裸的 % —— LaTeX 注释行除外（以 % 开头的那些）
    for (const [i, line] of src.split('\n').entries()) {
      if (line.trimStart().startsWith('%')) continue;
      const bare = /(^|[^\\])%/.exec(line);
      expect(bare, `第 ${i + 1} 行有裸百分号：${line}`).toBeNull();
    }
    expect(src).toContain('50\\%');
    expect(src).toContain('user\\_id');
    expect(src).toContain('order\\&item');
  });
});

describe('待补占位符：每一套模板都要让它活着且显眼', () => {
  it('两种形态都认', () => {
    expect(findPlaceholders('a【请补充】b').length).toBe(1);
    expect(findPlaceholders('a__（需补充：吞吐）__b').length).toBe(1);
    expect(findPlaceholders('干净的一句话').length).toBe(0);
  });

  it('切分后原文可以无损拼回 —— 切错了会丢字', () => {
    const t = '前面【请补充边界】中间__（需补充：数字）__后面';
    const parts = splitPlaceholders({ text: t, claimId: 'x', placeholders: findPlaceholders(t) });
    expect(parts.map((p) => p.text).join('')).toBe(t);
    expect(parts.filter((p) => p.placeholder).length).toBe(2);
  });

  it.each(BUILTIN_TEMPLATES.filter((t) => t.engine === 'html').map((t) => t.id))(
    'HTML 模板 %s 把占位符包成 .r-todo',
    (id) => {
      const html = renderTemplateHtml(doc(), id);
      expect(html).toContain('r-todo');
      expect(html).toContain('请写清楚哪部分是你做的');
    },
  );

  it.each(BUILTIN_TEMPLATES.filter((t) => t.engine === 'latex').map((t) => t.id))(
    'LaTeX 模板 %s 把占位符包成 \\todoph',
    (id) => {
      const src = renderTemplateLatex(doc(), id);
      expect(src).toContain('\\todoph{');
      expect(src).toContain('\\newcommand{\\todoph}');
    },
  );
});

describe('内容模型：所有模板共用一份，不会各自抄一遍', () => {
  it('实习和正式工作分成两节 —— 网申也是两张表', () => {
    const d = doc();
    expect(d.sections.map((s) => s.title)).toContain('工作经历');
    expect(d.sections.map((s) => s.title)).toContain('实习经历');
    const work = d.sections.find((s) => s.title === '工作经历')!;
    expect(work.entries.map((e) => e.what)).toEqual(['某某科技']);
  });

  it('没挂到公司上的要点进「项目经历」，且只出现一次', () => {
    const d = doc();
    const proj = d.sections.find((s) => s.title === '项目经历')!;
    expect(proj.bullets.map((b) => b.claimId)).toEqual(['c3']);
    const work = d.sections.find((s) => s.title === '工作经历')!;
    expect(work.entries[0]!.bullets.map((b) => b.claimId)).toEqual(['c1', 'c2']);
  });

  it('空小节不出现 —— 一个「证书与语言」的空标题比没有更难看', () => {
    const d = doc();
    expect(d.sections.every((s) => s.entries.length > 0 || s.bullets.length > 0)).toBe(true);
  });

  it.each(BUILTIN_TEMPLATES.map((t) => t.id))('模板 %s 渲染出的内容里每条要点都在', (id) => {
    const t = BUILTIN_TEMPLATES.find((x) => x.id === id)!;
    const out = t.engine === 'latex' ? renderTemplateLatex(doc(), id) : renderTemplateHtml(doc(), id);
    expect(out).toContain('某某科技');
    expect(out).toContain('某某大学');
    expect(out).toContain('P99');
  });
});

describe('模板清单', () => {
  it('刚好十套内置，HTML 五套 LaTeX 五套', () => {
    expect(BUILTIN_TEMPLATES.length).toBe(10);
    expect(BUILTIN_TEMPLATES.filter((t) => t.engine === 'html').length).toBe(5);
    expect(BUILTIN_TEMPLATES.filter((t) => t.engine === 'latex').length).toBe(5);
  });

  it('每一套参考过别人的都注明了来源和许可', () => {
    for (const t of BUILTIN_TEMPLATES) {
      if (!t.credit) continue;
      expect(t.credit.url).toMatch(/^https:\/\//);
      // 只用宽松许可。没写许可 = 保留所有权利，不能参考着重写后还声称有授权
      expect(['MIT', 'Apache-2.0', 'BSD-3-Clause', 'LPPL-1.3c']).toContain(t.credit.license);
    }
  });

  it('每一套都有一句说清适合谁的话', () => {
    for (const t of BUILTIN_TEMPLATES) expect(t.note.length).toBeGreaterThan(8);
  });
});

describe('导入自己的模板', () => {
  let dir: string;
  let prev: string | undefined;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-tpl-'));
    prev = process.env.ASSIT_DATA_DIR;
    process.env.ASSIT_DATA_DIR = dir;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.ASSIT_DATA_DIR;
    else process.env.ASSIT_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('导入一段 CSS 就能换皮', () => {
    importTemplate({ id: 'mine', name: '我的', engine: 'html', content: '.r-name{color:red}' });
    const html = renderTemplateHtml(doc(), 'mine');
    expect(html).toContain('.r-name{color:red}');
    // 骨架还是那套 —— 占位符照样显眼
    expect(html).toContain('r-todo');
    expect(removeTemplate('mine')).toBe(true);
  });

  it('拒绝和内置模板重名 —— 否则「换回默认」会变成做不到的事', () => {
    expect(() => importTemplate({ id: 'classic', name: 'x', engine: 'html', content: 'a{}' })).toThrow(
      BadTemplate,
    );
  });

  it('HTML 模板里出现 <script> 直接拒绝 —— 简历是在真实浏览器里渲染的', () => {
    expect(() =>
      importTemplate({ id: 'evil', name: 'x', engine: 'html', content: '<script>fetch("//x")</script>' }),
    ).toThrow(/script/i);
  });

  it('LaTeX 模板缺 {{body}} 时说清可用的占位符，而不是只说「格式错误」', () => {
    let msg = '';
    try {
      importTemplate({ id: 'mytex', name: 'x', engine: 'latex', content: '\\documentclass{article}' });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('{{body}}');
    expect(msg).toContain('{{name}}');
  });

  it('导入的 LaTeX 模板里，正文和姓名都被填进去且转义过', () => {
    importTemplate({
      id: 'mytex',
      name: '我的 TeX',
      engine: 'latex',
      content: '\\documentclass{ctexart}\\begin{document}{{name}}\n{{contacts}}\n{{body}}\\end{document}',
    });
    const src = renderTemplateLatex(doc(), 'mytex');
    expect(src).toContain('张三');
    expect(src).toContain('50\\%');
    expect(src).not.toContain('{{body}}');
  });

  it('id 不合法时拒绝 —— 它会变成文件名', () => {
    expect(() => importTemplate({ id: '../evil', name: 'x', engine: 'html', content: 'a{}' })).toThrow(
      BadTemplate,
    );
  });
});


// ── 真编译 + 真提取 ────────────────────────────────────────────────────────

function has(cmd: string): boolean {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * 这一组要本机有 LaTeX 引擎和 pdftotext，没有就跳过 —— 它不该是 CI 的硬门槛。
 *
 * 但它测的东西不能省：**PDF 里的文字能不能被机器读出来。**
 *
 * 踩过一次：ctex 在 macOS 上默认「正文 STSong + 加粗 STHeiti」，
 * 而 STHeiti 建不出 ToUnicode CMap。结果是 PDF 看着完全正常，
 * `pdftotext` 提取出来的姓名和每一个小标题全是乱码 ——
 * 而 ATS 读的就是提取出来的文本。一份名字提不出来的简历会在
 * 关键词筛选那关直接消失，你手里那份看起来还好好的。
 *
 * 所以验的是提取结果，不是 `%PDF-` 魔数（plan S0.3 也是这么要求的）。
 */
const canCompile = has('tectonic') || has('xelatex');
const canExtract = has('pdftotext');

describe.runIf(canCompile && canExtract)('LaTeX 真编译：PDF 里的字要能被机器读出来', () => {
  let outDir: string;
  beforeEach(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-pdf-'));
  });
  afterEach(() => fs.rmSync(outDir, { recursive: true, force: true }));

  it.each(BUILTIN_TEMPLATES.filter((t) => t.engine === 'latex').map((t) => t.id))(
    '%s 编译得出，且中文、百分号、下划线都提得出来',
    async (id) => {
      const probe = await probeLatex();
      expect(probe.engine).not.toBeNull();
      const src = renderTemplateLatex(doc(), id);
      const pdf = path.join(outDir, `${id}.pdf`);
      const r = await compileLatex(src, pdf, probe.engine!, { timeoutMs: 180_000 });
      expect(r.error ?? '').toBe('');
      expect(r.ok).toBe(true);

      const text = execFileSync('pdftotext', ['-enc', 'UTF-8', pdf, '-'], { encoding: 'utf8' });
      // 加粗的中文（姓名、小标题、公司名）—— 这几个当初全是乱码
      expect(text).toContain('张三');
      expect(text).toContain('工作经历');
      expect(text).toContain('某某科技');
      // 转义过的活字符，一个都不能少
      expect(text).toContain('50%');
      expect(text).toContain('user_id');
      expect(text).toContain('order&item');
      // 待补占位符要印在纸上 —— 它是「这份还不能发」的信号
      expect(text).toContain('请写清楚哪部分是你做的');
    },
    200_000,
  );
});
