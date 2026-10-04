import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LEVEL_FORBIDDEN_TERMS } from '@assit/contract';
import {
  BUILTIN_TEMPLATES,
  BadTemplate,
  allTemplates,
  checkCss,
  checkLatex,
  customTemplates,
  freeTemplateId,
  importTemplate,
  importTemplateChecked,
  openDb,
  previewCacheDir,
  previewKey,
  previewTemplate,
  removeTemplate,
  renderTemplateHtml,
  renderTemplateLatex,
  sampleDoc,
  type Db,
  type EngineProbe,
  type PdfRenderer,
} from '../packages/core/src/index.js';
import { seedClaimFile, seedProfileFile } from './helpers.js';

/**
 * 模板预览与导入。
 *
 * 守的是三件事：
 *   1. 每一套内置模板拿示例档案都排得出来 —— 预览格子里不该有一块空白
 *   2. 缓存键跟着「排出来的全文」走：模板改一个字、内容改一个字都要换键
 *   3. 导入的模板只管排版：不能往纸上加字，不能藏起待补占位符（DESIGN §13.7）
 */

let dir: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-tplprev-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 假的排版器：把 HTML 原样写进「PDF」，顺便数它被叫了几次 */
function fakePdf(): PdfRenderer & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (html: string, out: string) => {
    calls.push(html);
    fs.writeFileSync(out, `%PDF-fake\n${html}`);
    return { ok: true, pdfPath: out };
  }) as PdfRenderer & { calls: string[] };
  fn.calls = calls;
  return fn;
}

const noTex = async (): Promise<EngineProbe> => ({ engine: null, reason: '没装', install: [] });

const GOOD_CSS = '.r-name{color:#123}.r-section-title{border-bottom:2px solid #000}.r-contact+.r-contact::before{content:"·"}';
const GOOD_TEX = [
  '\\documentclass[UTF8]{ctexart}',
  '\\begin{document}',
  '{\\Large {{name}}} {{role}}\\par {{contacts}}',
  '{{body}}',
  '\\end{document}',
].join('\n');

describe('示例档案：所有人看到同一份，里面没有真人', () => {
  it('两次取到的一模一样 —— 不一样的话缓存键每次都变', () => {
    expect(JSON.stringify(sampleDoc())).toBe(JSON.stringify(sampleDoc()));
  });

  it('电话和邮箱是保留号段与 example.com', () => {
    const d = sampleDoc();
    const v = d.contacts.map((c) => c.value).join(' ');
    expect(v).toContain('example.com');
    expect(v).toContain('0000 0000');
  });

  it('带一个待补占位符 —— 预览要看得出模板把「还没写完」印成什么样', () => {
    const d = sampleDoc();
    const all = d.sections.flatMap((s) => [...s.bullets, ...s.entries.flatMap((e) => e.bullets)]);
    expect(all.some((b) => b.placeholders.length > 0)).toBe(true);
  });

  it('示例要点的措辞守「参与」那一档 —— 预览图会被人照着写', () => {
    const d = sampleDoc();
    const text = d.sections.flatMap((s) => [...s.bullets, ...s.entries.flatMap((e) => e.bullets)]).map((b) => b.text).join('\n');
    for (const w of LEVEL_FORBIDDEN_TERMS['参与']) expect(text.toLowerCase()).not.toContain(w.toLowerCase());
  });

  it.each(BUILTIN_TEMPLATES.map((t) => t.id))('内置模板 %s 拿示例档案排得出来，经历和教育都在', (id) => {
    const t = BUILTIN_TEMPLATES.find((x) => x.id === id)!;
    const out = t.engine === 'latex' ? renderTemplateLatex(sampleDoc(), id) : renderTemplateHtml(sampleDoc(), id);
    expect(out).toContain('林知远');
    expect(out).toContain('某云科技');
    expect(out).toContain('某某大学');
    expect(out).toContain(t.engine === 'latex' ? '\\todoph{' : 'r-todo');
  });
});

describe('预览：和生成走同一条排版路径，按全文缓存', () => {
  it.each(BUILTIN_TEMPLATES.filter((t) => t.engine === 'html').map((t) => t.id))(
    '网页模板 %s：第一次排，第二次直接用缓存',
    async (id) => {
      const pdf = fakePdf();
      const a = await previewTemplate(db, id, { pdf, renderer: 'fake' });
      expect(a.ok).toBe(true);
      expect(a.cached).toBe(false);
      expect(fs.existsSync(a.pdfPath!)).toBe(true);
      expect(a.pdfPath!.startsWith(previewCacheDir())).toBe(true);
      const b = await previewTemplate(db, id, { pdf, renderer: 'fake' });
      expect(b.cached).toBe(true);
      expect(b.pdfPath).toBe(a.pdfPath);
      expect(pdf.calls.length).toBe(1);
    },
  );

  it('LaTeX 模板本机没有 TeX 时明说要装 TeX，不留空白', async () => {
    const r = await previewTemplate(db, 'tex-bar', { pdf: fakePdf(), probe: noTex });
    expect(r.ok).toBe(false);
    expect(r.needs).toBe('tex');
    expect(r.error).toContain('需要先装 TeX');
  });

  it('排不出来时说原因，而且这次进程里不再重排', async () => {
    let calls = 0;
    const broken: PdfRenderer = async () => {
      calls++;
      return { ok: false, reason: '页面加载失败' };
    };
    const a = await previewTemplate(db, 'compact', { pdf: broken, renderer: 'broken' });
    expect(a.ok).toBe(false);
    expect(a.error).toContain('页面加载失败');
    await previewTemplate(db, 'compact', { pdf: broken, renderer: 'broken' });
    expect(calls).toBe(1);
  });

  it('同时要十几张也一张一张排 —— 外壳只有一个排版用的 WebView', async () => {
    let running = 0;
    let peak = 0;
    const slow: PdfRenderer = async (html, out) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 15));
      fs.writeFileSync(out, html);
      running--;
      return { ok: true, pdfPath: out };
    };
    const ids = BUILTIN_TEMPLATES.filter((t) => t.engine === 'html').map((t) => t.id);
    const rs = await Promise.all(ids.map((id) => previewTemplate(db, id, { pdf: slow, renderer: 'slow' })));
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(peak).toBe(1);
  });

  it('不存在的模板直接抛，不是一张「排不出来」的格子', async () => {
    await expect(previewTemplate(db, 'nope', { pdf: fakePdf() })).rejects.toThrow(BadTemplate);
  });
});

describe('缓存键：模板或内容改一个字就换', () => {
  it('同样的全文、同样的排版器 → 同一个键', () => {
    const html = renderTemplateHtml(sampleDoc(), 'classic');
    expect(previewKey('html', html, 'webkit')).toBe(previewKey('html', html, 'webkit'));
  });

  it('换模板、换内容、换排版器都换键', () => {
    const doc = sampleDoc();
    const base = previewKey('html', renderTemplateHtml(doc, 'classic'), 'webkit');
    expect(previewKey('html', renderTemplateHtml(doc, 'minimal'), 'webkit')).not.toBe(base);
    const other = { ...doc, name: '林知近' };
    expect(previewKey('html', renderTemplateHtml(other, 'classic'), 'webkit')).not.toBe(base);
    expect(previewKey('html', renderTemplateHtml(doc, 'classic'), 'chrome')).not.toBe(base);
  });

  it('导入的 CSS 改了一个字，预览就重排，旧的那张清掉', async () => {
    const pdf = fakePdf();
    await importTemplateChecked({ id: 'mine', name: '我的', engine: 'html', content: GOOD_CSS }, { pdf, renderer: 'fake' });
    const a = await previewTemplate(db, 'mine', { pdf, renderer: 'fake' });
    expect(a.cached).toBe(true);   // 导入时的试排就是这张

    removeTemplate('mine');
    await importTemplateChecked(
      { id: 'mine', name: '我的', engine: 'html', content: GOOD_CSS.replace('#123', '#124') },
      { pdf, renderer: 'fake' },
    );
    const b = await previewTemplate(db, 'mine', { pdf, renderer: 'fake' });
    expect(b.pdfPath).not.toBe(a.pdfPath);
    expect(fs.existsSync(a.pdfPath!)).toBe(false);
    expect(pdf.calls.length).toBe(2);
  });
});

describe('用我的内容预览：只在这台机器上排，不进存档', () => {
  it('用的是你的档案和最近一版的正文，落在系统临时目录', async () => {
    seedProfileFile(dir);
    seedClaimFile(db, dir, { id: 'claim-inv-001' });
    db.prepare(`INSERT INTO resume_versions (id, label, target_role, format) VALUES ('rv1', '后端-2026-10-01', '后端开发', 'pdf')`).run();
    db.prepare(`INSERT INTO resume_bullets (id, resume_version_id, claim_id, section, text, sort_order)
                VALUES ('b1', 'rv1', 'claim-inv-001', '项目', '重构订单服务库存扣减链路，消除并发超卖', 0)`).run();
    const artifacts = (db.prepare('SELECT COUNT(*) n FROM artifacts').get() as { n: number }).n;

    const pdf = fakePdf();
    const r = await previewTemplate(db, 'classic', { source: 'mine', pdf, renderer: 'fake' });
    expect(r.ok).toBe(true);
    expect(r.note).toContain('后端-2026-10-01');
    expect(pdf.calls[0]).toContain('李工');
    expect(pdf.calls[0]).toContain('重构订单服务库存扣减链路');
    // 带着真名和电话的那张不进数据目录，也不进内容寻址存档
    expect(r.pdfPath!.startsWith(dir)).toBe(false);
    expect(r.pdfPath!.startsWith(fs.realpathSync(os.tmpdir())) || r.pdfPath!.startsWith(os.tmpdir())).toBe(true);
    expect((db.prepare('SELECT COUNT(*) n FROM artifacts').get() as { n: number }).n).toBe(artifacts);
  });

  it('档案读不出来时说去事实库，不甩路径和命令', async () => {
    let msg = '';
    try {
      await previewTemplate(db, 'classic', { source: 'mine', pdf: fakePdf() });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('个人资料');
    expect(msg).not.toMatch(/assit |\.yaml|\/Users\//);
  });
});

describe('导入网页模板：只换外观，不往纸上加字', () => {
  it('正常的 CSS 能过', () => {
    expect(checkCss(GOOD_CSS)).toEqual([]);
  });

  it.each([
    ['content 里的字', '.r-bullet::before{content:"主导："}'],
    ['转义写出来的字', '.r-bullet::before{content:"\\4E3B\\5BFC"}'],
    ['content 里的数字', '.r-bullet::after{content:" 30%"}'],
    ['计数器印出的数字', '.r-bullet{counter-increment:x}.r-bullet::after{content:counter(x) "%"}'],
    ['quotes 换成字', '.r-what{quotes:"负责" ""}.r-what::before{content:open-quote}'],
    ['list-style-type 写成字', '.r-bullet{list-style-type:"牵头 "}'],
    ['@counter-style', '@counter-style lead{system:cyclic;symbols:主导}.r-bullets{list-style:lead}'],
  ])('拒绝：%s', (_why, css) => {
    expect(checkCss(css).length).toBeGreaterThan(0);
  });

  it.each([
    ['给 .r-todo 写样式', '.r-todo{display:none}'],
    ['转义过的 .r-todo', '.r\\-todo{display:none}'],
    [':has() 挑出带占位符的要点', '.r-bullet:has(span){display:none}'],
  ])('拒绝藏占位符：%s', (_why, css) => {
    expect(checkCss(css).length).toBeGreaterThan(0);
  });

  it.each([
    ['跳出 <style>', '.r-name{color:red}</style><img src=x onerror=alert(1)>'],
    ['@import', '@import url(https://example.com/a.css);.r-name{color:red}'],
    ['外部图片', '.resume{background:url(https://example.com/a.png)}'],
    ['本地文件', '.resume{background:url(file:///etc/passwd)}'],
  ])('拒绝：%s', (_why, css) => {
    expect(checkCss(css).length).toBeGreaterThan(0);
  });

  it.each([
    ['字体名', '.resume{font-family:"Songti SC","PingFang SC",serif}'],
    ['网格区域名', '.resume{display:grid;grid-template-areas:"head head" "side main"}'],
    ['内嵌图片', '.r-head{background:url(data:image/png;base64,iVBORw0KGgo=)}'],
    ['分隔符', '.r-contact+.r-contact::before{content:"\\2022"}'],
  ])('放行：%s', (_why, css) => {
    expect(checkCss(css)).toEqual([]);
  });

  it('一个类名都没用到的 CSS 拒绝，并列出认得的类名', () => {
    const p = checkCss('body{color:red}');
    expect(p.join('')).toContain('.r-bullet');
  });

  it('几处问题一次说全', () => {
    let msg = '';
    try {
      importTemplate({ id: 'x', name: 'x', engine: 'html', content: '.r-todo{display:none}.r-bullet::before{content:"主导"}' });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('2 处');
  });

  it('任何模板下占位符的样子都钉在行内 —— 藏它的 CSS 压不过行内的 !important', () => {
    importTemplate({ id: 'hider', name: 'x', engine: 'html', content: '.resume .r-bullets .r-bullet span{display:none!important;color:transparent!important}' });
    for (const id of ['hider', ...BUILTIN_TEMPLATES.filter((t) => t.engine === 'html').map((t) => t.id)]) {
      const html = renderTemplateHtml(sampleDoc(), id);
      const span = /<span class="r-todo" style="([^"]*)">/.exec(html);
      expect(span, id).not.toBeNull();
      expect(span![1]).toContain('display:inline!important');
      expect(span![1]).toContain('visibility:visible!important');
      expect(span![1]).toContain('color:#8a5a00!important');
    }
  });
});

describe('导入 LaTeX 模板：正文是我们的，占位符是我们画的', () => {
  it('正常的模板能过', () => {
    expect(checkLatex(GOOD_TEX)).toEqual([]);
  });

  it('没加中文支持拒绝 —— 小节标题会印成空白', () => {
    expect(checkLatex(GOOD_TEX.replace('ctexart', 'article')).join('')).toContain('中文');
    expect(checkLatex(GOOD_TEX.replace('ctexart', 'article').replace('\\begin{document}', '\\usepackage{xeCJK}\n\\begin{document}'))).toEqual([]);
  });

  it('{{body}} 出现两次拒绝 —— 正文会印两遍', () => {
    expect(checkLatex(GOOD_TEX.replace('{{body}}', '{{body}}\n{{body}}')).join('')).toContain('只能出现一次');
  });

  it('{{body}} 在正文环境外拒绝', () => {
    expect(checkLatex(GOOD_TEX.replace('{{body}}\n', '').replace('\\begin{document}', '{{body}}\n\\begin{document}')).length).toBeGreaterThan(0);
  });

  it('拼错的占位符拒绝 —— 否则会原样印在抬头上', () => {
    expect(checkLatex(GOOD_TEX.replace('{{name}}', '{{nmae}}')).join('')).toContain('{{nmae}}');
  });

  it('模板自带越级用词拒绝 —— 那几个字对每一条经历都印', () => {
    expect(checkLatex(GOOD_TEX.replace('{{body}}', '主导多个核心项目\n{{body}}')).join('')).toContain('主导');
    expect(checkLatex(GOOD_TEX.replace('{{body}}', 'Led the platform team\n{{body}}')).join('')).toMatch(/led/i);
  });

  it('越级用词只在注释里、或者只是宏名的一部分，不算', () => {
    expect(checkLatex(GOOD_TEX.replace('{{body}}', '% 这里原来写着「主导」\n{{body}}'))).toEqual([]);
    expect(checkLatex(GOOD_TEX.replace('\\begin{document}', '\\newcommand{\\led}{x}\n\\begin{document}'))).toEqual([]);
  });

  it('执行命令的写法拒绝', () => {
    expect(checkLatex(GOOD_TEX.replace('{{body}}', '\\immediate\\write18{rm -rf ~}\n{{body}}')).length).toBeGreaterThan(0);
  });

  it('注释里的 {{body}} 不会被替换成正文 —— 否则第一行留在注释里、其余几行成了活代码', () => {
    importTemplate({ id: 'cmt', name: 'x', engine: 'latex', content: GOOD_TEX.replace('{{body}}', '% 正文放在 {{body}}\n{{body}}') });
    const src = renderTemplateLatex(sampleDoc(), 'cmt');
    expect(src.match(/\\begingroup/g)?.length).toBe(1);
    expect(src).toContain('% 正文放在 {{body}}');
  });

  it('名字里写着 $\' 也原样印出来 —— 替换串里的 $\' 会被换成「这一行剩下的部分」', () => {
    importTemplate({ id: 'dollar', name: 'x', engine: 'latex', content: GOOD_TEX });
    const d = sampleDoc();
    d.name = "价格 $' 符号";
    const src = renderTemplateLatex(d, 'dollar');
    expect(src).toContain("价格 \\$' 符号");
  });

  it('模板自己把 \\todoph 定义成空的也没用：正文前我们重新定义它', () => {
    importTemplate({
      id: 'blank',
      name: 'x',
      engine: 'latex',
      content: GOOD_TEX.replace('\\begin{document}', '\\newcommand{\\todoph}[1]{}\n\\AtBeginDocument{\\renewcommand{\\todoph}[1]{}}\n\\begin{document}'),
    });
    const src = renderTemplateLatex(sampleDoc(), 'blank');
    const body = src.indexOf('\\begingroup');
    expect(body).toBeGreaterThan(src.indexOf('\\AtBeginDocument'));
    expect(src.slice(body)).toMatch(/^\\begingroup\n\\def\\todoph#1\{\\colorbox\{todobg\}/);
  });
});

describe('导入：先试排，排得出来才落盘', () => {
  it('试排失败就不导入，配置目录里什么都不留', async () => {
    const broken: PdfRenderer = async () => ({ ok: false, reason: '页面加载失败' });
    await expect(
      importTemplateChecked({ id: 'mine', name: '我的', engine: 'html', content: GOOD_CSS }, { pdf: broken, renderer: 'broken-import' }),
    ).rejects.toThrow(/试排.*没排出来/s);
    expect(customTemplates()).toEqual([]);
  });

  it('导进来马上能在模板列表（也就是生成的下拉）里选到，预览已经排好', async () => {
    const pdf = fakePdf();
    const r = await importTemplateChecked(
      { id: 'mine', name: '我的', engine: 'html', content: GOOD_CSS, source: 'https://example.com/tpl', license: 'MIT' },
      { pdf, renderer: 'fake' },
    );
    expect(r.preview.ok).toBe(true);
    expect(allTemplates().map((t) => t.id)).toContain('mine');
    const t = customTemplates().find((x) => x.id === 'mine')!;
    expect(t.credit).toEqual({ source: 'https://example.com/tpl', url: 'https://example.com/tpl', license: 'MIT' });
  });

  it('本机没有 TeX 时 LaTeX 模板照样导入，但说清没试排', async () => {
    const r = await importTemplateChecked({ id: 'mytex', name: 'x', engine: 'latex', content: GOOD_TEX }, { probe: noTex });
    expect(r.warnings.join('')).toContain('没有 TeX');
    expect(r.preview.needs).toBe('tex');
    expect(allTemplates().map((t) => t.id)).toContain('mytex');
  });

  it('存在 config/templates 下 —— 跟着备份走', () => {
    importTemplate({ id: 'mine', name: 'x', engine: 'html', content: GOOD_CSS });
    expect(fs.existsSync(path.join(dir, 'config', 'templates', 'mine.css'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'config', 'templates', 'mine.json'))).toBe(true);
  });

  it('旧位置（数据根下的 templates/）导入过的照样认得、删得掉', () => {
    const old = path.join(dir, 'templates');
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, 'legacy.css'), GOOD_CSS);
    fs.writeFileSync(path.join(old, 'legacy.json'), JSON.stringify({ id: 'legacy', name: '旧的', engine: 'html' }));
    expect(customTemplates().map((t) => t.id)).toEqual(['legacy']);
    expect(renderTemplateHtml(sampleDoc(), 'legacy')).toContain('#123');
    expect(removeTemplate('legacy')).toBe(true);
    expect(customTemplates()).toEqual([]);
  });

  it('都叫 resume.tex 的两份不会互相覆盖', () => {
    expect(freeTemplateId('resume')).toBe('resume');
    importTemplate({ id: 'resume', name: 'x', engine: 'latex', content: GOOD_TEX });
    expect(freeTemplateId('resume')).toBe('resume-2');
    expect(freeTemplateId('classic')).toBe('classic-2');
    expect(freeTemplateId('我的简历')).toBe('tpl');
  });

  it('删除只认合法 id，内置的删不掉', () => {
    // 模板 id 会拼进文件名：`../victim` 指向 config/ 下面别人的文件
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'victim.json'), '{}');
    expect(removeTemplate('../victim')).toBe(false);
    expect(fs.existsSync(path.join(dir, 'config', 'victim.json'))).toBe(true);
    expect(removeTemplate('classic')).toBe(false);
  });
});

// ── 真编译：导入的 LaTeX 模板 ──────────────────────────────────────────────

function has(cmd: string): boolean {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * 一份只写了抬头和 {{body}} 的模板要能编得出来 —— 正文用到的宏（\entryhead、rbullets）
 * 它一个都没定义，靠的是我们插在导言区末尾的默认定义。这一组还顺带证明：
 * 模板把 \todoph 定义成空的，占位符照样印在纸上（验的是提取出来的文字，不是源码）。
 * 本机没有 TeX 或 pdftotext 就跳过。
 */
describe.runIf((has('tectonic') || has('xelatex')) && has('pdftotext'))('导入的 LaTeX 模板真编译', () => {
  it('没定义正文宏也编得出来，想藏占位符也藏不掉', async () => {
    const hostile = GOOD_TEX.replace(
      '\\begin{document}',
      '\\newcommand{\\todoph}[1]{}\n\\AtBeginDocument{\\renewcommand{\\todoph}[1]{}}\n\\begin{document}',
    );
    const r = await importTemplateChecked({ id: 'hostile', name: 'x', engine: 'latex', content: hostile }, {});
    expect(r.preview.error ?? '').toBe('');
    expect(r.preview.ok).toBe(true);
    const text = execFileSync('pdftotext', ['-enc', 'UTF-8', r.preview.pdfPath!, '-'], { encoding: 'utf8' });
    expect(text).toContain('林知远');
    expect(text).toContain('工作经历');
    expect(text).toContain('cache_meta');
    expect(text).toContain('需补充');
  }, 200_000);
});
