import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { ALL_TASKS } from '@assit/core';

/**
 * 纪律测试（DESIGN §12.3）：界面上、命令行上的每一行字，都要能指回一条会被执行的代码。
 *
 * 四种形态都真出过，而且都不报错：设置页列着一个没人调的「JD 抽取」、`mail scan --apply`
 * 写着「写进库」而 `opts.apply` 从没被读、今日页直接写「界面还没做」、自动提交只靠「我们没写」保证。
 * 指不回去的，要么补实现，要么删掉 —— 留着最差，它让人以为那件事已经在发生。
 *
 * 前两条读 TypeScript 语法树而不是 grep：注释里写一句 `task: 'x'`、类型注解里写一个
 * `fooBar?: string`，都不算「调用了」「读了」。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SKIP_DIRS = new Set(['node_modules', '.build', 'dist', '.git', 'Generated']);

function walk(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) out.push(...walk(rel, exts));
    } else if (exts.some((x) => e.name.endsWith(x))) {
      out.push(rel);
    }
  }
  return out;
}

const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8');
const parse = (rel: string): ts.SourceFile =>
  ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const lineOf = (n: ts.Node): number => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;

function forEachNode(node: ts.Node, fn: (n: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, (c) => forEachNode(c, fn));
}

/** 字符串字面量的值。先剥掉 `as X` / `satisfies X` / 括号 —— `task: 'x' as Task` 也是在调 x */
function literal(n: ts.Node | undefined): string | null {
  while (n && (ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isParenthesizedExpression(n) || ts.isTypeAssertionExpression(n))) {
    n = n.expression;
  }
  return n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null;
}

// ── ① 路由表里的任务必须有调用方 ──────────────────────────────────────────

/**
 * 每个任务被谁调了：从 models/ 导入的 `complete`，第一个参数是对象字面量、`task` 是字符串字面量。
 * models/ 自己不算（那里是定义和路由，不是调用方）；`*.generated.ts` 是生成物。
 * 只认导入进来的那个名字 —— 别处恰好也有个叫 complete 的函数，不能拿来充数。
 */
function taskCallers(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const files = walk('packages/core/src', ['.ts']).filter(
    (f) => !f.includes(`${path.sep}models${path.sep}`) && !f.endsWith('.generated.ts') && !f.endsWith('.d.ts'),
  );
  for (const f of files) {
    const sf = parse(f);
    const local = new Set<string>();
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !literal(st.moduleSpecifier)?.includes('/models/')) continue;
      const named = st.importClause?.namedBindings;
      if (!named || !ts.isNamedImports(named)) continue;
      for (const el of named.elements) {
        if ((el.propertyName ?? el.name).text === 'complete' && !el.isTypeOnly) local.add(el.name.text);
      }
    }
    if (local.size === 0) continue;
    forEachNode(sf, (n) => {
      if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || !local.has(n.expression.text)) return;
      const arg = n.arguments[0];
      if (!arg || !ts.isObjectLiteralExpression(arg)) return;
      for (const p of arg.properties) {
        if (!ts.isPropertyAssignment(p) || p.name.getText(sf) !== 'task') continue;
        const task = literal(p.initializer);
        if (task) out.set(task, [...(out.get(task) ?? []), `${f}:${lineOf(n)}`]);
      }
    });
  }
  return out;
}

// ── ② CLI 声明的 option 必须被 action 读 ──────────────────────────────────

const CLI = 'apps/cli/src/index.ts';

/** commander 的属性名：`--foo-bar <v>` → fooBar，`--no-foo` → foo，只有短名的 `-x` → x */
function optionKey(flags: string): string {
  const long = flags.match(/--([A-Za-z0-9-]+)/)?.[1];
  const name = long ? long.replace(/^no-/, '') : (flags.match(/-([A-Za-z0-9])/)?.[1] ?? flags);
  return name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/**
 * 一段函数里「读到」的属性名：`o.fooBar`、`o['fooBar']`、解构出来的 `{ fooBar }` / `{ fooBar: x }`。
 * 把选项对象整个交给同文件里的另一个函数（`sourcesDoctor(opts)`）时，顺着读那个函数。
 * 类型注解里的 `fooBar?: string` 不是读 —— 它是 PropertySignature，这里不收。
 */
function namesRead(fn: ts.Node, locals: Map<string, ts.Node>, seen = new Set<ts.Node>()): Set<string> {
  const out = new Set<string>();
  if (seen.has(fn)) return out;
  seen.add(fn);
  forEachNode(fn, (n) => {
    if (ts.isPropertyAccessExpression(n)) out.add(n.name.text);
    else if (ts.isElementAccessExpression(n)) {
      const k = literal(n.argumentExpression);
      if (k) out.add(k);
    } else if (ts.isBindingElement(n)) {
      const k = n.propertyName ?? n.name;
      if (ts.isIdentifier(k)) out.add(k.text);
      else {
        const s = literal(k);
        if (s) out.add(s);
      }
    } else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const target = locals.get(n.expression.text);
      if (target && n.arguments.some((a) => ts.isIdentifier(a))) {
        for (const k of namesRead(target, locals, seen)) out.add(k);
      }
    }
  });
  return out;
}

interface OptionGap {
  where: string;
  flags: string;
  key: string;
}

function cliOptionGaps(): { gaps: OptionGap[]; orphans: string[]; checked: number } {
  const sf = parse(CLI);
  const locals = new Map<string, ts.Node>();
  forEachNode(sf, (n) => {
    if (ts.isFunctionDeclaration(n) && n.name) locals.set(n.name.text, n);
    if (
      ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer &&
      (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
    ) {
      locals.set(n.name.text, n.initializer);
    }
  });

  const gaps: OptionGap[] = [];
  const claimed = new Set<ts.Node>();
  let checked = 0;
  forEachNode(sf, (n) => {
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return;
    if (n.expression.name.text !== 'action') return;
    const fn = n.arguments[0];
    if (!fn) return;
    // 顺着链往回走到 .command(...)：这一段里的 option 都归这个 action
    const flags: string[] = [];
    let where = 'assit';
    let e: ts.Expression = n.expression.expression;
    while (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
      const name = e.expression.name.text;
      if (name === 'option' || name === 'requiredOption') {
        claimed.add(e);
        const f = literal(e.arguments[0]);
        if (f) flags.push(f);
      }
      if (name === 'command') {
        where = `${literal(e.arguments[0]) ?? '?'}（第 ${lineOf(e)} 行）`;
        break;
      }
      e = e.expression.expression;
    }
    const reads = namesRead(fn, locals);
    for (const f of flags) {
      checked++;
      const key = optionKey(f);
      if (!reads.has(key)) gaps.push({ where, flags: f, key });
    }
  });

  // 声明了 option、链上却没有 action 的（比如挂在只有子命令的父命令上）：commander 会照收不误，没有人读
  const orphans: string[] = [];
  forEachNode(sf, (n) => {
    if (
      ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
      ['option', 'requiredOption'].includes(n.expression.name.text) && !claimed.has(n)
    ) {
      orphans.push(`${literal(n.arguments[0]) ?? '?'}（第 ${lineOf(n)} 行）`);
    }
  });
  return { gaps, orphans, checked };
}

// ── ③ 界面正文不得出现「还没做 / 暂不支持」 ───────────────────────────────

/**
 * 说「这个功能还不在」的字。TODO / FIXME 区分大小写：`.r-todo`（简历占位符的 class）、
 * `\todoph`（LaTeX 宏）是正经名字，不是一句没做完的话。
 */
const UNFINISHED = [
  /还没做|还没有做|还没实现|还没有实现|暂不支持|暂时不支持|尚不支持|尚未支持|尚未实现|未实现|功能开发中|正在开发中|敬请期待|即将(?:推出|上线|支持|开放)|以后再做|后续(?:版本)?(?:支持|再做|实现)/,
  /coming soon|not (?:yet )?implemented|not supported yet/i,
  /\bTODO\b|\bFIXME\b/,
];
const isUnfinished = (s: string): boolean => UNFINISHED.some((re) => re.test(s));

/** TS 源码里的字符串字面量（含模板字符串的各段）。注释不在语法树的字面量里，天然不算 */
function tsStrings(rel: string): { text: string; line: number }[] {
  const sf = parse(rel);
  const out: { text: string; line: number }[] = [];
  forEachNode(sf, (n) => {
    if (
      ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)
    ) {
      out.push({ text: n.text, line: lineOf(n) });
    }
  });
  return out;
}

/**
 * Swift 的字符串字面量。手写一个小词法器：要认行注释和可以嵌套的块注释、
 * `"…"`、`"""…"""`、`#"…"#` 原始字符串，以及插值 `\( … )` 里又套着的字符串。
 * 只取字面量的字，插值里的代码不算界面上的字（但它里面的字符串字面量算）。
 */
function swiftStrings(src: string): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = [];
  let i = 0;
  const lineAt = (p: number): number => src.slice(0, p).split('\n').length;

  function code(stopAtParen: boolean): void {
    let depth = 0;
    while (i < src.length) {
      const c = src[i]!;
      if (c === '/' && src[i + 1] === '/') {
        while (i < src.length && src[i] !== '\n') i++;
      } else if (c === '/' && src[i + 1] === '*') {
        let d = 0;
        while (i < src.length) {
          if (src[i] === '/' && src[i + 1] === '*') { d++; i += 2; continue; }
          if (src[i] === '*' && src[i + 1] === '/') { d--; i += 2; if (d === 0) break; continue; }
          i++;
        }
      } else if (c === '"' || (c === '#' && /^#+"/.test(src.slice(i, i + 8)))) {
        string();
      } else if (stopAtParen && c === '(') {
        depth++; i++;
      } else if (stopAtParen && c === ')') {
        if (depth === 0) { i++; return; }
        depth--; i++;
      } else {
        i++;
      }
    }
  }

  function string(): void {
    const start = i;
    let hashes = 0;
    while (src[i] === '#') { hashes++; i++; }
    const multi = src.startsWith('"""', i);
    i += multi ? 3 : 1;
    const close = (multi ? '"""' : '"') + '#'.repeat(hashes);
    const esc = '\\' + '#'.repeat(hashes);
    let text = '';
    while (i < src.length) {
      if (src.startsWith(close, i)) { i += close.length; break; }
      if (src.startsWith(esc, i)) {
        const after = src[i + esc.length];
        if (after === '(') {
          i += esc.length + 1;
          text += ' ';
          code(true); // 插值：里面是代码，可能又有字符串
          continue;
        }
        text += src.slice(i, i + esc.length + 1);
        i += esc.length + 1;
        continue;
      }
      if (!multi && src[i] === '\n') break; // 坏字面量，别把后面整个文件吞进来
      text += src[i];
      i++;
    }
    out.push({ text, line: lineAt(start) });
  }

  code(false);
  return out;
}

// ── ④ 源码里不得出现提交表单的写法 ────────────────────────────────────────

/**
 * 交给页面的脚本是字符串，所以注释和字符串一起扫，不做任何剥离。
 * `requestSubmit`、`form['submit']()`、`submit.call`、派一个 submit 事件，都是同一件事的别名。
 * 引号前允许一个反斜杠：脚本写在 Swift 字符串里时是 `[\"submit\"]`。
 */
const SUBMIT = [
  /\.\s*(?:requestSubmit|submit)\s*\(/,
  /\[\s*\\?['"`](?:requestSubmit|submit)\\?['"`]\s*\]\s*\(/,
  /\.\s*(?:requestSubmit|submit)\s*\.\s*(?:call|apply)\s*\(/,
  /new\s+(?:Submit)?Event\s*\(\s*\\?['"`]submit\\?['"`]/,
];

// ── 断言 ─────────────────────────────────────────────────────────────────

describe('纪律：界面上的每一行都对应一条真实代码路径（DESIGN §12.3）', () => {
  it('路由表里的每个任务在 core 里都有调用方', () => {
    const callers = taskCallers();
    const orphan = ALL_TASKS.filter((t) => !callers.has(t));
    expect(
      orphan,
      `这些任务列在路由表里（「assit providers」逐条印出来），但 core 里没有一处 complete({ task }) 调它：${orphan.join('、')}。` +
        '要么接上调用方，要么从 Task / ALL_TASKS 里删掉',
    ).toEqual([]);
    // 反过来：调用方用的任务名都在路由表里，不然那次调用永远是 NoProviderAvailable
    const unknown = [...callers.keys()].filter((t) => !(ALL_TASKS as string[]).includes(t));
    expect(unknown, `调用了路由表里没有的任务：${unknown.join('、')}`).toEqual([]);
  });

  it('命令行每个 option 都被它那条命令的 action 读到', () => {
    const { gaps, orphans, checked } = cliOptionGaps();
    // 切分认错了（比如整份文件一个 option 都没归到 action 上），下面两条会空着通过 —— 先挡住这种「全绿」
    expect(checked).toBeGreaterThan(100);
    expect(
      gaps.map((g) => `${g.where} ${g.flags}（应读 ${g.key}）`),
      'help 里写着这个 option，action 里却从没读它：要么接上，要么删掉',
    ).toEqual([]);
    expect(orphans, '这些 option 所在的那条链上没有 action，没有人会读到它').toEqual([]);
  });

  it('界面上和会原样上屏的报错里，没有「还没做 / 暂不支持」', () => {
    const hits: string[] = [];
    for (const f of walk('apps/macos/Sources', ['.swift'])) {
      for (const s of swiftStrings(read(f))) {
        if (isUnfinished(s.text)) hits.push(`${f}:${s.line} 「${s.text.slice(0, 60)}」`);
      }
    }
    const ts_ = [
      ...walk('packages/core/src', ['.ts']).filter((f) => !f.endsWith('.generated.ts') && !f.endsWith('.d.ts')),
      ...walk('apps/sidecar/src', ['.ts']),
      ...walk('apps/cli/src', ['.ts']),
    ];
    for (const f of ts_) {
      for (const s of tsStrings(f)) {
        if (isUnfinished(s.text)) hits.push(`${f}:${s.line} 「${s.text.slice(0, 60)}」`);
      }
    }
    expect(hits, '界面上那一行字指不回一条会执行的代码：要么做完，要么删掉这句').toEqual([]);
  });

  it('源码里没有提交表单的写法（注释和交给页面的脚本字符串一起算）', () => {
    const files = [
      ...walk('packages', ['.ts', '.js', '.mjs']),
      ...walk('apps', ['.ts', '.js', '.mjs', '.swift']),
    ].filter((f) => !f.endsWith('.d.ts'));
    expect(files.length).toBeGreaterThan(100);
    const hits: string[] = [];
    for (const f of files) {
      read(f).split('\n').forEach((l, i) => {
        if (SUBMIT.some((re) => re.test(l))) hits.push(`${f}:${i + 1} ${l.trim().slice(0, 100)}`);
      });
    }
    expect(
      hits,
      '提交只能走自动投递那条窄路（usecases/auto-apply.ts 的点击意图），任何地方都不许直接提交表单',
    ).toEqual([]);
  });

  // 词法器自己也得对：认错了注释和字符串的边界，上面那条要么误报、要么静静放过
  it('Swift 字符串的切法：注释不算、插值里的字符串算、原始字符串和多行字符串都认', () => {
    const src = [
      '// 还没做：注释里的不算',
      '/* 外层 /* 嵌套的 */ 暂不支持 */',
      'let a = "已保存"',
      'let b = "共 \\(n) 条，\\(x ? "未实现" : "好")"',
      'let c = #"原始 "引号" 字符串"#',
      'let d = """',
      '  多行',
      '  第二行',
      '  """',
      'let e = "https://example.com" // 行尾注释 TODO',
    ].join('\n');
    const got = swiftStrings(src).map((s) => s.text);
    expect(got).toContain('已保存');
    expect(got).toContain('未实现');
    expect(got).toContain('原始 "引号" 字符串');
    expect(got.some((t) => t.includes('多行') && t.includes('第二行'))).toBe(true);
    expect(got).toContain('https://example.com');
    expect(got.join('|')).not.toMatch(/还没做|暂不支持|TODO/);
  });

  it('option 名的换算和 commander 一致', () => {
    expect(optionKey('--use-local <engine>')).toBe('useLocal');
    expect(optionKey('--no-cache')).toBe('cache');
    expect(optionKey('-f, --force')).toBe('force');
    expect(optionKey('--author <id...>')).toBe('author');
  });
});
