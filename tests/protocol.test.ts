import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CHANNELS, FILL_JS, HOST_CHANNELS, READ_LOCATION_JS, READ_TEXT_JS, OUTLINE_JS, SCROLL_JS, SHELL_ONLY, SNAPSHOT_JS,
  UPLOAD_BODY, UPLOAD_JS, bossDom, BOSS_CHAT_STATE_JS, BOSS_CHAT_PAGE_JS, bossChatWriteJs, PORTAL_DETAIL_JS, ucAgent,
  GOOGLE_RESULTS_JS, PAGE_LD_JS, PAGE_LINKS_JS, PAGE_TEXT_JS, CLICKABLES_JS, CLICK_POINT_JS,
  FORM_OUTLINE_JS, OPTIONS_JS, DATE_PANEL_JS, TYPE_FOCUSED_JS, ESCAPE_JS, READ_REFS_JS, APPLY_STATE_JS, POPUP_PROBE_JS, ucFormAgent,
} from '@assit/core';

/**
 * 调用契约的纪律测试（DESIGN §12.3 那一组里的第一个）。
 *
 * `IpcProtocol` 让「通道名、参数、返回类型」三者对不上时编译不过，但有几件事
 * 它管不到，而它们都只在运行到那个面板时才炸：
 *
 *   - 协议里声明了通道，却没有人实现；
 *   - sidecar 实现了协议里没有的通道；
 *   - 纯外壳通道被 sidecar 也接了一遍（那它到底谁说了算）；
 *   - 外壳该提供的反向能力少了一项。
 *
 * 这里靠读源码补上 —— 读文本而不是 import，因为被读的那几个文件分属
 * 不同的运行环境（sidecar 是 Node，Host.swift 根本不是 TypeScript）。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string): string => fs.readFileSync(path.join(root, p), 'utf8');

const SIDECAR = 'apps/sidecar/src/handlers.ts';
/** 外壳提供给 sidecar 的反向能力实现在这里（Electron 那份已经删了） */
const HOST = 'apps/macos/Sources/ChapterVerse/Host.swift';

const pick = (file: string, re: RegExp): Set<string> =>
  new Set([...read(file).matchAll(re)].map((m) => m[1]!));

const inSidecar = pick(SIDECAR, /\bon\('([a-z:-]+)'/g);

/**
 * 已经翻到 Swift 外壳的通道 —— **从 package.json 的 gen:swift 读，不在这里再抄一份**。
 *
 * 这里原来是一份手写清单，注释写着「加新面板时这里和 package.json 要一起改」。
 * 那句话本身就是问题：两份清单必然有一份先忘。真忘过一次 ——
 * 往 package.json 加了三个通道、生成物也更新了，这个测试却拿旧清单重新生成，
 * 于是报「忘了 pnpm gen:swift」，而实际情况恰好相反。
 */
const SWIFT_CHANNELS = ((): string[] => {
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
  const args = pkg.scripts['gen:swift']!.split(/\s+/);
  // node scripts/gen-swift-protocol.mjs <输出路径> <通道...>
  return args.slice(3);
})();

const shellOnly = new Set<string>(SHELL_ONLY);
const sidecarChannels = CHANNELS.filter((c) => !shellOnly.has(c));

describe('外壳调用契约', () => {
  it('sidecar 实现了协议里除纯外壳之外的每个通道', () => {
    const missing = sidecarChannels.filter((c) => !inSidecar.has(c));
    expect(missing, `这些通道声明了但 sidecar 没实现：${missing.join(', ')}`).toEqual([]);
  });

  /**
   * 纯外壳通道是外壳自己接的（`resume:open` 用 NSWorkspace 打开，
   * `dialog:*` 是 NSOpenPanel）。它们一旦也出现在 sidecar 里，
   * 「谁说了算」就取决于注册顺序 —— 而那种 bug 只会在某个面板上表现出来。
   */
  it('纯外壳通道没有被 sidecar 也接一遍', () => {
    const both = SHELL_ONLY.filter((c) => inSidecar.has(c));
    expect(both, `这些通道该由外壳自己接，sidecar 不该碰：${both.join(', ')}`).toEqual([]);
  });

  it('纯外壳通道不进外壳的生成客户端', () => {
    // 生成物里出现它，等于外壳会把它发给 sidecar，而那边没人接
    const leaked = SHELL_ONLY.filter((c) => (SWIFT_CHANNELS as string[]).includes(c));
    expect(leaked, `这些通道不该出现在 gen:swift 的清单里：${leaked.join(', ')}`).toEqual([]);
  });

  it('sidecar 没有实现协议外的通道', () => {
    const declared = new Set<string>(CHANNELS);
    const stray = [...inSidecar].filter((c) => !declared.has(c));
    expect(stray, `这些实现不在协议里：${stray.join(', ')}`).toEqual([]);
  });

  it('反向能力在外壳里都有实现', () => {
    const impl = pick(HOST, /case "(host:[a-z-]+)"/g);
    const missing = HOST_CHANNELS.filter((c) => !impl.has(c));
    expect(missing, `sidecar 会要但外壳没给：${missing.join(', ')}`).toEqual([]);
  });

  /**
   * 这一条是整个迁移的分界线：sidecar 不认识任何外壳。
   *
   * 它一旦 import 了外壳侧的东西（当年是 electron），「换外壳时它一行不用改」
   * 就不再成立 —— 而这种依赖是悄悄长出来的：有人要弹个对话框，顺手 import
   * 一下就通了。需要外壳能力的地方只有一条路：`host()` 反向调用。
   */
  it('sidecar 不认识任何外壳', () => {
    const offenders = fs
      .readdirSync(path.join(root, 'apps/sidecar/src'))
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => {
        const src = read(`apps/sidecar/src/${f}`);
        // electron 现在连依赖都不是了，但这条留着 —— 它拦的是这一类，不是那一个
        if (/from 'electron'|require\('electron'\)/.test(src)) return true;
        // 相对 import 爬出 apps/sidecar，只可能是爬去了另一个 app
        return /from '\.\.\/\.\.\//.test(src);
      });
    expect(offenders, `sidecar 不该认识外壳：${offenders.join(', ')}`).toEqual([]);
  });

  /**
   * 和 `tests/migrations.test.ts` 防的是同一类事：真源改了、生成物没跟上。
   * SQL 那边忘了 `pnpm gen:migrations`，桌面端的表结构会比 CLI 少一张；
   * 协议这边忘了 `pnpm gen:swift`，macOS 外壳会在运行时解析失败 ——
   * 而且只在点开那个面板时才炸。
   */
  it('Swift 类型和协议没有漂移（忘了 pnpm gen:swift 会红）', () => {
    const generated = 'apps/macos/Sources/ChapterVerse/Generated/Protocol.swift';
    if (!fs.existsSync(path.join(root, generated))) return;   // 还没开始 Swift 外壳时跳过
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-swiftgen-'));
    const out = path.join(tmp, 'Protocol.swift');
    try {
      execFileSync(
        'node',
        ['scripts/gen-swift-protocol.mjs', out, ...SWIFT_CHANNELS],
        { cwd: root, stdio: 'pipe' },
      );
      expect(
        fs.readFileSync(out, 'utf8'),
        '协议改过了但没重新生成 Swift —— 跑一次 pnpm gen:swift',
      ).toBe(read(generated));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);

  /**
   * 诚实性闸门的协议层落点。
   *
   * `responsibility_level` 是简历上最容易膨胀、也最容易在面试里被戳破的一栏。
   * 2026-09-30 之前它由训练自动改（真实面试答砸就降级），调用契约里没有任何通道让人改它；
   * 现在反过来：训练只改准备度，账本由人改 —— 所以要有一条人工修订的通道，
   * 而这条测试钉的是**它只有一条，而且要说理由**。
   *
   * 清单里另外两条也能动到这一栏，但都只是「退回一条事件记录的旧值」、留补偿事件：
   * `claims:undo`（撤销一次改动）和 `claims:review-auto-edit`（复核训练当年的自动改动）。
   * 能把它设成任意一档的，只有 `claims:set-level`。空理由那一半在 sidecar.test.ts
   * 里对着真起来的 sidecar 断言（readiness.test.ts 另对 usecase 断言一遍）。
   */
  it('改责任等级只有一条路，而且要说理由', () => {
    const writers = CHANNELS.filter((c) => c.startsWith('claims:') && /set-|undo|review-/.test(c)).sort();
    // set-boundary / set-details（2026-10-13）各自只写一栏，claims-workbench.test.ts 断言它们碰不到参与程度。
    // create / import-resume 只给**新建**的要点定初值，改不了已有的那条
    expect(writers, '主张的写通道变了，确认责任等级仍然只有 set-level 一条路能设').toEqual([
      'claims:review-auto-edit',
      'claims:set-boundary',
      'claims:set-details',
      'claims:set-level',
      'claims:set-status',
      'claims:set-wording',
      'claims:undo',
    ]);
    const levelSetters = CHANNELS.filter((c) => /level/.test(c));
    expect(levelSetters).toEqual(['claims:set-level']);
    // 理由不在外壳里挡：handler 直接交给 setLevel，空理由在 core 里抛
    expect(read(SIDECAR)).toMatch(/on\('claims:set-level'[\s\S]{0,160}ucClaims\.setLevel\(/);
  });

  it('通道名没有重复声明', () => {
    expect(new Set(CHANNELS).size).toBe(CHANNELS.length);
  });
});

/**
 * 内置浏览器的三条底线（DESIGN §4.2 ⑤ / §7.2 / §13.1），能拿源码断言的部分。
 *
 * 「零注入」「不点页面」写在注释里挡不住任何东西 —— 下一个人要在侧栏加个
 * 「一键打招呼」，顺手写一句 `.click()` 就通了。所以对着**真正交给页面的那些字符串**
 * 和外壳里浏览器那两个文件扫一遍。
 */
describe('内置浏览器：零注入、隔离世界、页面脚本不点击', () => {
  const BROWSER_SWIFT = [
    'apps/macos/Sources/ChapterVerse/WebHost.swift',
    'apps/macos/Sources/ChapterVerse/BrowserWindow.swift',
  ];

  it('七项网页能力都在反向契约里（外壳实现了没有，由上面那条「反向能力在外壳里都有实现」管）', () => {
    expect(HOST_CHANNELS.filter((c) => c.startsWith('host:web-')).sort()).toEqual([
      'host:web-capabilities', 'host:web-click', 'host:web-close', 'host:web-eval', 'host:web-open', 'host:web-tabs', 'host:web-upload',
    ]);
  });

  it('点击只有一个出口：HostBrowserBridge.click，它在送鼠标事件之前按字核一遍（投递、沟通、登录、提交不点）', () => {
    // 别处直接叫 host:web-click 就绕过了 web/click.ts 那道核对 —— 侧栏加个「一键打招呼」最省事的写法正是这样
    const files = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((d) =>
      d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []);
    const callers = [...files('packages/core/src'), ...files('apps/sidecar/src'), ...files('apps/cli/src')]
      .filter((f) => read(f).includes("'host:web-click'"));
    expect(callers.sort()).toEqual(['packages/core/src/protocol/index.ts', 'packages/core/src/web/host-bridge.ts']);
    const bridge = read('packages/core/src/web/host-bridge.ts');
    const at = bridge.indexOf("this.host('host:web-click'");
    expect(bridge.slice(Math.max(0, at - 400), at)).toMatch(/if \(why\) throw new ClickVetoed\(why\)/);
  });

  it('交给页面的 JS 不发请求、不点按钮、不往页面里塞脚本', () => {
    const scripts: Record<string, string> = {
      SNAPSHOT: SNAPSHOT_JS(), FILL: FILL_JS('@e1', 'x'), UPLOAD_BODY, UPLOAD: UPLOAD_JS('@e1', 'a.pdf', 'application/pdf', 'AA=='),
      READ_TEXT: READ_TEXT_JS, READ_LOCATION: READ_LOCATION_JS, SCROLL: SCROLL_JS, OUTLINE: OUTLINE_JS(),
      'BOSS 列表': bossDom.listJs, 'BOSS 详情': bossDom.detailJs,
      'BOSS 列表就绪': bossDom.listReadyJs, 'BOSS 详情就绪': bossDom.detailReadyJs, 'BOSS 当前页': bossDom.currentJs,
      // 自动投递打招呼前后读的那一眼：只读弹层里的字，点「立即沟通」的是外壳送的鼠标事件
      'BOSS 打招呼前后': BOSS_CHAT_STATE_JS,
      // 聊天页：读开着哪个对话、写进招呼语。「发送」是外壳送的鼠标事件，写的那一段不派回车
      'BOSS 聊天页': BOSS_CHAT_PAGE_JS, 'BOSS 写进聊天框': bossChatWriteJs('您好'),
      '官网详情页': PORTAL_DETAIL_JS, '采集助手读搜索结果': ucAgent.LIST_LINKS_JS,
      'Google 结果': GOOGLE_RESULTS_JS, '页面结构化数据': PAGE_LD_JS, '页面上的招聘链接': PAGE_LINKS_JS, '页面文字': PAGE_TEXT_JS,
      // 点击的两段只读：列出能点的、算出点在哪。真的点下去是外壳送的鼠标事件，不在页面脚本里
      '可点元素': CLICKABLES_JS(), '点在哪': CLICK_POINT_JS('@k1'),
      // 网申助手的几段：读表、读弹层选项、读日期面板、往有焦点的框里打字、收起弹层（Escape，不发回车）、读回核对
      '表单大纲': FORM_OUTLINE_JS(), '弹层选项': OPTIONS_JS(), '日期面板': DATE_PANEL_JS, '打字': TYPE_FOCUSED_JS('x'),
      '收起弹层': ESCAPE_JS, '读回': READ_REFS_JS(['@e1', '@k1']), '投递状态': APPLY_STATE_JS, '自检读表单状态': ucFormAgent.FIXTURE_STATE_JS,
      '弹层探针': POPUP_PROBE_JS,
    };
    const banned = /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|\.click\s*\(|\.submit\s*\(|requestSubmit|createElement\s*\(|appendChild|insertAdjacent|innerHTML\s*=|\beval\s*\(|new\s+Function/;
    const hits = Object.entries(scripts).filter(([, js]) => banned.test(js)).map(([k, js]) => `${k}: ${js.match(banned)![0]}`);
    expect(hits, `这些片段越界了：${hits.join('；')}`).toEqual([]);
  });

  it('外壳只在隔离世界（.defaultClient）里跑页面脚本，从不进页面世界', () => {
    for (const f of BROWSER_SWIFT) {
      const src = read(f);
      expect(src, `${f} 碰了页面世界`).not.toMatch(/WKContentWorld\.page\b|(?:in|contentWorld):\s*\.page\b/);
      const calls = [...src.matchAll(/(evaluateJavaScript|callAsyncJavaScript)\(/g)];
      for (const c of calls) {
        const tail = src.slice(c.index!, c.index! + 260);
        expect(tail, `${f} 里有一处 ${c[1]} 没指定 .defaultClient`).toMatch(/in:\s*\.defaultClient/);
      }
    }
    // 跑页面脚本的只有 WebHost 那一处 —— 窗口和侧栏不自己跑 JS
    expect(read(BROWSER_SWIFT[1]!)).not.toMatch(/evaluateJavaScript|callAsyncJavaScript/);
  });

  it('外壳的浏览器代码里没有自己写的页面脚本：没有点击、没有提交、没有派事件', () => {
    for (const f of BROWSER_SWIFT) {
      expect(read(f), `${f} 里出现了点页面的代码`).not.toMatch(/\.click\s*\(|\.submit\s*\(|requestSubmit|dispatchEvent|querySelector/);
    }
  });
});
