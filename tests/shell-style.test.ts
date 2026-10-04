import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 外壳的按钮长相守门（apps/macos，读 Swift 源码）。
 *
 * 全 App 的按钮默认是纸色按钮（`Design.swift` 的 `.paper`），而 SwiftUI 的按钮样式
 * 只能从树根往下传：主窗口、截图、每一张 sheet 各是一棵树，漏一棵，那一棵里的按钮
 * 就悄悄退回系统的白胶囊 —— 不报错，只有看图才知道（用户就是看图发现的）。
 * 所以树根只许从 `Design.swift` 的两个入口长出来，这里拦绕过它们的写法。
 *
 * 读文本而不是编译：这些约束 Swift 编译器表达不了。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = 'apps/macos/Sources/ChapterVerse';
const DESIGN = 'Design.swift';

/** 去掉注释再扫 —— 注释里写「不用 `.borderedProminent`」是在解释规则，不是违反它 */
const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    // 行尾注释要求 // 前面是空白，免得把字符串里的 https:// 当成注释切掉
    .map((l) => l.replace(/\s\/\/.*$/, ''))
    .join('\n');

const sources = (): Array<[string, string]> =>
  fs
    .readdirSync(path.join(root, DIR))
    .filter((f) => f.endsWith('.swift'))
    .map((f) => [f, code(fs.readFileSync(path.join(root, DIR, f), 'utf8'))]);

describe('外壳按钮：每一棵视图树都从纸色入口长出来', () => {
  it('sheet 和 NSHostingView 只在 Design.swift 里直接用（其余走 paperSheet / paperHost）', () => {
    const raw = /\.(?:sheet|popover|fullScreenCover)\s*\(|\bNSHosting(?:View|Controller)\s*[(<]/g;
    const hits = sources()
      .filter(([f]) => f !== DESIGN)
      .flatMap(([f, src]) => [...src.matchAll(raw)].map((m) => `${f}: ${m[0]}`));
    expect(
      hits,
      `这些地方绕过了纸色入口，里面的按钮会变回系统胶囊：${hits.join('；')}。` +
        '弹 sheet 用 .paperSheet(isPresented:) / .paperSheet(item:)，装视图树用 paperHost(_:)',
    ).toEqual([]);
  });

  it('两个入口自己确实挂了纸色按钮（入口被掏空，上面那条就守了个寂寞）', () => {
    const design = code(fs.readFileSync(path.join(root, DIR, DESIGN), 'utf8'));
    const body = (sig: RegExp, len: number): string[] =>
      [...design.matchAll(sig)].map((m) => design.slice(m.index!, m.index! + len));

    const host = body(/func paperHost\b/g, 220);
    expect(host, 'paperHost 不见了').toHaveLength(1);
    expect(host[0]).toMatch(/\bbuttonStyle\(\.paper\)/);

    const sheets = body(/func paperSheet\b/g, 260);
    expect(sheets.length, 'paperSheet 的 isPresented / item 两种写法都要有').toBe(2);
    for (const s of sheets) expect(s).toMatch(/\bonPaper\(\)/);
    const paper = body(/func onPaper\b/g, 160);
    expect(paper, 'onPaper 不见了').toHaveLength(1);
    expect(paper[0]).toMatch(/\bbuttonStyle\(\.paper\)/);
    // sheet 的底也是纸 —— 不然纸色按钮浮在系统的灰白上，又是两张皮
    expect(paper[0]).toMatch(/\bbackground\(D\.paper\)/);
  });

  it('不用系统按钮样式（白胶囊和强调色蓝都不是这套界面里的东西）', () => {
    const system =
      /\.buttonStyle\(\s*(?:\.(?:bordered|borderedProminent|borderless|link|automatic|accessoryBar|accessoryBarAction)\b|(?:Bordered|BorderedProminent|Borderless|Link|Default|Automatic)ButtonStyle\s*\()/g;
    const hits = sources().flatMap(([f, src]) => [...src.matchAll(system)].map((m) => `${f}: ${m[0]}`));
    expect(
      hits,
      `这些按钮用了系统样式：${hits.join('；')}。主操作 .ink，其余默认就是 .paper（不用写），` +
        '低频的 .note，纯图标 .icon',
    ).toEqual([]);
  });
});
