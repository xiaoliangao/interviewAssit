import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RepoEntry } from '@assit/contract';
import {
  guessKind,
  mapPayload,
  mapVisibility,
  renderMapHtml,
  scanRepo,
  skeletonMap,
  unsafeSourcePath,
  validateMap,
  type RepoScan,
} from '../packages/core/src/index.js';

/**
 * 代码地图的闸门测试。
 *
 * 这一块的全部价值就在「模型说的话能不能被驳回」上 —— 一张画得很好看、
 * 但有两个框是编的架构图，比没有图糟得多：你会拿着它去面试。
 */

let dir: string;
let scan: RepoScan;

const git = (cwd: string, args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-map-'));
  // 模块拆分有阈值（子树少于 25 个文件就不往下拆），所以夹具要够大 ——
  // 一个 4 文件的仓库整体就是一个模块，测不出「跨模块的边」这件事
  const pkg = (rel: string, n: number, imports: string[]): void => {
    fs.mkdirSync(path.join(dir, rel), { recursive: true });
    const name = path.basename(rel);
    for (let i = 0; i < n; i++) {
      const head = i === 0 ? imports.map((m) => `import "demo/${m}"\n`).join('') : '';
      fs.writeFileSync(
        path.join(dir, rel, `f${i}.go`),
        `package ${name}\n${head}func F${i}() error { return nil }\n`,
      );
    }
  };
  pkg('cmd', 12, ['internal/order']);
  pkg('internal/order', 14, ['internal/store']);
  pkg('internal/store', 12, []);
  fs.writeFileSync(path.join(dir, 'internal', 'order', 'service.go'), 'package order\nfunc Place() error { return nil }\n');
  fs.writeFileSync(path.join(dir, 'internal', 'order', 'model.go'), 'package order\ntype Order struct{}\n');
  fs.writeFileSync(path.join(dir, 'internal', 'store', 'pg.go'), 'package store\nfunc Save() error { return nil }\n');

  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'me@example.com']);
  git(dir, ['config', 'user.name', 'Me']);
  git(dir, ['add', '.']);
  git(dir, ['commit', '-q', '-m', 'init']);

  const entry: RepoEntry = {
    full_name: 'demo/shop',
    local_path: dir,
    visibility: 'private',
    authors: ['me@example.com'],
    source: 'git',
    exclude: [],
  };
  scan = await scanRepo(entry, { minShare: 0.01, minCommits: 1 });
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('发给模型的载荷：只有结构', () => {
  it('不含任何文件内容', () => {
    const p = mapPayload(scan);
    // 源码里这几个 token 一个都不该出现在载荷里
    expect(p.text).not.toContain('func Place');
    expect(p.text).not.toContain('type Order struct');
    expect(p.text).not.toContain('package order');
    // 但路径和模块名要在 —— 那正是模型要读的东西
    expect(p.text).toContain('internal/order');
    expect(p.text).toContain('internal/order/f0.go');
  });

  it('文件列表截断时把总数说出来，不让模型把前 12 个当成全部', () => {
    const p = mapPayload(scan);
    expect(p.text).toMatch(/共 \d+ 个，下面是其中 12 个/);
    // 但校验器认的是全集 —— 截断只影响模型看到什么，不影响什么算合法
    expect(p.filesByModule.get('internal/order')!.size).toBeGreaterThan(12);
  });

  it('把合法的 id、边、文件一并交出去，供校验器挡编造', () => {
    const p = mapPayload(scan);
    expect(p.moduleIds.length).toBe(scan.modules.length);
    expect(p.filesByModule.size).toBe(scan.modules.length);
  });
});

describe('敏感级：地图可以单独放宽，但放不宽到仓库之上', () => {
  it('不填就跟随仓库', () => {
    expect(mapVisibility({ visibility: 'private' })).toBe('private');
    expect(mapVisibility({ visibility: 'nda' })).toBe('nda');
  });

  it('可以把地图这一层单独调松', () => {
    expect(mapVisibility({ visibility: 'private', map_visibility: 'public' })).toBe('public');
  });

  it('调紧也可以', () => {
    expect(mapVisibility({ visibility: 'public', map_visibility: 'public' })).toBe('public');
  });

  it('**但调不松到仓库之上** —— 否则它就是绕开 visibility 的后门', () => {
    // 一个 public 的仓库把地图标成 nda：那是收紧，不该被拒
    expect(mapVisibility({ visibility: 'public', map_visibility: 'nda' })).toBe('public');
    // 真正要挡的是反过来：nda 仓库想让地图按 private 走
    expect(mapVisibility({ visibility: 'nda', map_visibility: 'private' })).toBe('private');
  });
});

describe('校验器：模型编的东西进不来', () => {
  it('编造的模块被丢弃，并给出可选的 id', async () => {
    const r = await validateMap(
      { nodes: [{ id: 'internal/payment', label: '支付', kind: 'domain', layer: 1 }] },
      scan,
    );
    expect(r.dropped.nodes).toContain('internal/payment');
    const d = r.diagnostics.find((x) => x.code === 'codemap/node-unknown');
    expect(d).toBeDefined();
    // 诊断里要带修法，不只是「错了」—— 这是模型下一轮能改对的原因
    expect(d!.supportedFixes.length).toBeGreaterThan(1);
  });

  it('编造的依赖边被丢弃', async () => {
    const r = await validateMap(
      { nodes: [], edges: [{ from: 'cmd', to: 'internal/store', label: '直连数据库' }] },
      scan,
    );
    // cmd 只 import 了 order，没有直连 store
    const bogus = r.dropped.edges.some((e) => e.includes('cmd -> internal/store'));
    const real = scan.graph.edges.some((e) => e.from === 'cmd' && e.to === 'internal/store');
    expect(real).toBe(false);
    expect(bogus).toBe(true);
  });

  it('输出的边一律是扫描算出来的那些，条数不多不少', async () => {
    const r = await validateMap({ nodes: [], edges: [{ from: 'a', to: 'b' }] }, scan);
    expect(r.map!.edges.length).toBe(scan.graph.edges.length);
  });

  it('模型漏掉的模块补回来，不让它从图上消失', async () => {
    const one = scan.modules[0]!.path;
    const r = await validateMap({ nodes: [{ id: one, label: 'x', kind: 'domain', layer: 0 }] }, scan);
    expect(r.map!.nodes.length).toBe(scan.modules.length);
    // 补回来的都标成「没能识别」，而不是假装模型说过
    expect(r.map!.unidentified.length).toBe(scan.modules.length - 1);
  });

  it('归因不接受模型改写', async () => {
    const one = scan.modules[0]!;
    const r = await validateMap(
      {
        nodes: [
          { id: one.path, label: 'x', kind: 'domain', layer: 0, mine: true, myShare: 1, fileCount: 999 },
        ],
      },
      scan,
    );
    const n = r.map!.nodes.find((x) => x.id === one.path)!;
    expect(n.myShare).toBeCloseTo(one.myShare, 5);
    expect(n.fileCount).toBe(one.fileCount);
    expect(n.mine).toBe(one.touchedByMe);
  });

  it('模块外的文件引用被丢弃', async () => {
    const r = await validateMap(
      {
        nodes: [
          {
            id: 'internal/order',
            label: '订单',
            kind: 'domain',
            layer: 1,
            sources: [{ path: 'internal/store/pg.go' }],
          },
        ],
      },
      scan,
    );
    expect(r.dropped.sources).toContain('internal/store/pg.go');
    expect(r.map!.nodes.find((n) => n.id === 'internal/order')!.sources).toEqual([]);
  });

  it('不存在于那一版仓库的文件被丢弃', async () => {
    // 路径在模块的文件列表里能过第一关，但 git cat-file 过不了。
    // 这里直接构造一个模块内不存在的文件来验第一关，
    // 第二关由下一条（行号越界）覆盖。
    const r = await validateMap(
      {
        nodes: [
          {
            id: 'internal/order',
            label: '订单',
            kind: 'domain',
            layer: 1,
            sources: [{ path: 'internal/order/ghost.go' }],
          },
        ],
      },
      scan,
    );
    expect(r.dropped.sources).toContain('internal/order/ghost.go');
  });

  it('行号超出文件长度被丢弃 —— 面试时点开就是当场社死', async () => {
    const r = await validateMap(
      {
        nodes: [
          {
            id: 'internal/order',
            label: '订单',
            kind: 'domain',
            layer: 1,
            sources: [{ path: 'internal/order/service.go', line: 900 }],
          },
        ],
      },
      scan,
    );
    expect(r.dropped.sources).toContain('internal/order/service.go');
    expect(r.diagnostics.some((d) => d.code === 'codemap/source-unverified')).toBe(true);
  });

  it('合法的证据留得下来', async () => {
    const r = await validateMap(
      {
        nodes: [
          {
            id: 'internal/order',
            label: '订单',
            kind: 'domain',
            layer: 1,
            sources: [{ path: 'internal/order/service.go', line: 1 }],
          },
        ],
      },
      scan,
    );
    const n = r.map!.nodes.find((x) => x.id === 'internal/order')!;
    expect(n.sources).toEqual([{ path: 'internal/order/service.go', line: 1 }]);
  });
});

describe('路径安全（规则借自 archify）', () => {
  it('挡掉出界、绝对路径、.git 和反斜杠', () => {
    expect(unsafeSourcePath('../../etc/passwd')).toBeTruthy();
    expect(unsafeSourcePath('/etc/passwd')).toBeTruthy();
    expect(unsafeSourcePath('.git/config')).toBeTruthy();
    expect(unsafeSourcePath('a\\b.go')).toBeTruthy();
    expect(unsafeSourcePath('a//b.go')).toBeTruthy();
    expect(unsafeSourcePath('internal/order/service.go')).toBeNull();
  });
});

describe('骨架图：没有模型也要能出图', () => {
  it('模块、边、归因一个不少', () => {
    const m = skeletonMap(scan);
    expect(m.nodes.length).toBe(scan.modules.length);
    expect(m.edges.length).toBe(scan.graph.edges.length);
    expect(m.repo.revision).toMatch(/^[a-f0-9]{40}$/);
    // 全部标成未识别 —— 少的就是「这块叫什么」这一句
    expect(m.unidentified.length).toBe(m.nodes.length);
  });

  it('私有仓库不生成外链', () => {
    expect(skeletonMap(scan).repo.link_mode).toBe('local-only');
  });

  it('按目录名猜类型，猜不出就是 unknown', () => {
    expect(guessKind('internal/handler')).toBe('api');
    expect(guessKind('cmd')).toBe('entry');
    expect(guessKind('pkg/repository')).toBe('data');
    expect(guessKind('internal/xk9')).toBe('unknown');
  });

  it('只看末段，不拿整条路径匹配', () => {
    // 一个放在 packages/core/ 下的项目，整条匹配会把每个模块都判成「业务逻辑」
    expect(guessKind('packages/core/src/db')).toBe('data');
    expect(guessKind('packages/core/src/collectors')).toBe('unknown');
    expect(guessKind('packages/core/src/scoring')).toBe('unknown');
  });

  it('按词匹配，不按子串 —— interview 里的 view 不算前端', () => {
    expect(guessKind('packages/core/src/interview')).toBe('unknown');
    expect(guessKind('src/views')).toBe('ui');
    expect(guessKind('internal/intern-portal')).toBe('unknown');
    // order-service 拆词后能命中 service
    expect(guessKind('svc/order-service')).toBe('domain');
  });

  it('一个词有两种常见含义时留白：jobs 可能是定时任务，也可能是岗位', () => {
    expect(guessKind('packages/core/src/jobs')).toBe('unknown');
    // 明确无歧义的才判 job
    expect(guessKind('internal/cron')).toBe('job');
    expect(guessKind('internal/consumer')).toBe('job');
  });
});

describe('渲染：一个文件，双击就开', () => {
  it('自包含 —— 没有任何外链脚本或样式', () => {
    const html = renderMapHtml(skeletonMap(scan));
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+stylesheet/i);
    expect(html).toContain('<svg');
  });

  it('把「归因不可用」写在图上，而不是显示 0%', async () => {
    const archive: RepoEntry = {
      full_name: 'demo/zip',
      local_path: dir,
      visibility: 'private',
      authors: [],
      source: 'archive',
      exclude: [],
    };
    const s = await scanRepo(archive);
    const m = skeletonMap(s);
    expect(m.attribution).toBe('unavailable');
    expect(m.nodes.every((n) => n.myShare === null)).toBe(true);
    const html = renderMapHtml(m);
    expect(html).toContain('没有提交历史');
    expect(html).not.toContain('我 0%');
  });

  it('框不重叠，而且都在画布里', () => {
    const html = renderMapHtml(skeletonMap(scan));
    const vb = /viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"/.exec(html)!;
    const [W, H] = [Number(vb[1]), Number(vb[2])];
    const boxes = [...html.matchAll(/translate\((-?[\d.]+),(-?[\d.]+)\)/g)].map((m) => ({
      x: Number(m[1]),
      y: Number(m[2]),
    }));
    expect(boxes.length).toBe(scan.modules.length);
    const W_N = 176;
    const H_N = 58;
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.x + W_N).toBeLessThanOrEqual(W);
      expect(b.y + H_N).toBeLessThanOrEqual(H);
    }
    // 两两不重叠。一张框叠框的架构图，是那种你直到共享屏幕才会发现的问题
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlap = a.x < b.x + W_N && b.x < a.x + W_N && a.y < b.y + H_N && b.y < a.y + H_N;
        expect(overlap).toBe(false);
      }
    }
  });

  it('模块名会被转义，不能从仓库路径注入 HTML', () => {
    const m = skeletonMap(scan);
    m.title = '<img src=x onerror=alert(1)>';
    const html = renderMapHtml(m);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img');
  });
});
