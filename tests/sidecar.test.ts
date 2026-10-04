import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Frame } from '@assit/core';
import { decodeArgs, encodeArgs, lineSplitter, writeFrame } from '@assit/core';
import { seedProfileFile } from './helpers.js';
import { stubPage } from './dom-stub.js';
import { BOSS_DETAIL_URL, BOSS_JOB_ID, bossDetailHtml } from './web-fakes.js';

/**
 * 传输层的集成测试：真起一个 sidecar 进程，真走 stdio 上的帧。
 *
 * 其余 54 个文件测的是 core 里的领域逻辑，测不到「换成进程边界之后还成不成立」——
 * 而进程边界恰恰是整个外壳替换计划的支点。这里验的四件事，
 * 每一件都只有真跑起来才会暴露：
 *
 *   ① 进程能起来、能报 ready、能把库打开
 *   ② call / reply 一个来回，包括异常要变成结构化的错误而不是让调用方挂着
 *   ③ 反向调用（sidecar 向宿主要能力）走得通
 *   ④ 二进制（录音的 PCM 帧）过 JSON 不会坏
 *
 * 用普通 node + tsx 跑，不需要 Electron —— 和整套测试保持一致。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let dir: string;
let child: ChildProcess;
let ready: Frame & { t: 'ready' };

const pending = new Map<number, (f: Extract<Frame, { t: 'reply' }>) => void>();
/** 宿主这一侧的反向能力实现。测试里用假的，真外壳用 dialog / printToPDF */
let hostImpl: (ch: string, args: unknown[]) => unknown = () => {
  throw new Error('这个用例没准备反向能力');
};
const hostCalls: string[] = [];
let seq = 0;

function call(ch: string, args: unknown[] = []): Promise<Extract<Frame, { t: 'reply' }>> {
  const id = ++seq;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    writeFrame(child.stdin!, { t: 'call', id, ch: ch as never, args });
  });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-sidecar-'));
  seedProfileFile(dir);

  child = spawn(
    path.join(root, 'node_modules/.bin/tsx'),
    [path.join(root, 'apps/sidecar/src/index.ts')],
    { env: { ...process.env, ASSIT_DATA_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'] },
  );

  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('sidecar 30 秒没起来')), 30_000);
    child.stdout!.on(
      'data',
      lineSplitter((f) => {
        if (f.t === 'ready') {
          ready = f;
          clearTimeout(t);
          resolve();
          return;
        }
        if (f.t === 'reply') {
          pending.get(f.id)?.(f);
          pending.delete(f.id);
          return;
        }
        if (f.t === 'host-call') {
          hostCalls.push(f.ch);
          try {
            writeFrame(child.stdin!, {
              t: 'host-reply',
              id: f.id,
              ok: true,
              data: hostImpl(f.ch, f.args),
            });
          } catch (e) {
            writeFrame(child.stdin!, {
              t: 'host-reply',
              id: f.id,
              ok: false,
              error: (e as Error).message,
            });
          }
        }
      }),
    );
    child.on('exit', (code) => reject(new Error(`sidecar 提前退出 code=${code}`)));
  });
}, 40_000);

afterAll(() => {
  child?.stdin?.end();
  child?.kill('SIGTERM');
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * 帧切分单独测，不起进程。
 *
 * 管道不保证一次 data 事件正好是一帧：长帧会被切开，短帧会被粘在一起。
 * 集成测试里的帧都很小，正好每次都是完整的一行 —— 所以它证明不了切分是对的
 * （变异验过：把缓存逻辑删掉，集成测试照样全绿）。这一组专门补那个洞。
 */
describe('帧切分', () => {
  const frame = (n: number): string =>
    JSON.stringify({ t: 'log', line: `第${n}帧 —— 中文、emoji 🎧、引号"和\\n转义` });

  it('一帧在任意字节位置被切开都能拼回来', () => {
    const buf = Buffer.from(`${frame(1)}\n`, 'utf8');
    for (let cut = 1; cut < buf.length; cut++) {
      const got: Frame[] = [];
      const feed = lineSplitter((f) => got.push(f));
      feed(buf.subarray(0, cut));
      feed(buf.subarray(cut));
      expect(got, `在第 ${cut} 字节切开时丢了帧`).toHaveLength(1);
      expect((got[0] as { line: string }).line).toBe(
        (JSON.parse(frame(1)) as { line: string }).line,
      );
    }
  });

  it('多帧粘在一个 chunk 里要全部认出来', () => {
    const got: Frame[] = [];
    const feed = lineSplitter((f) => got.push(f));
    feed(Buffer.from([frame(1), frame(2), frame(3)].map((f) => `${f}\n`).join(''), 'utf8'));
    expect(got).toHaveLength(3);
  });

  it('半帧留在缓冲里，等下一个 chunk 补齐才交出去', () => {
    const got: Frame[] = [];
    const feed = lineSplitter((f) => got.push(f));
    const whole = `${frame(1)}\n`;
    feed(Buffer.from(whole.slice(0, 10), 'utf8'));
    expect(got).toHaveLength(0);
    feed(Buffer.from(whole.slice(10), 'utf8'));
    expect(got).toHaveLength(1);
  });
});

describe('sidecar 传输层', () => {
  it('起得来，并且用的是给它的那个数据目录', () => {
    expect(ready.dataDir).toBe(dir);
    expect(ready.dbPath).toContain(dir);
    expect(ready.pid).toBeGreaterThan(0);
  });

  it('一个来回：call 出去，reply 回来', async () => {
    const r = await call('app:context', []);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ctx = r.data as { dataDir: string; claimCount: number };
    expect(ctx.dataDir).toBe(dir);
    expect(typeof ctx.claimCount).toBe('number');
  });

  it('handler 抛出的异常变成结构化错误，而不是让调用方永远等下去', async () => {
    const r = await call('jobs:detail', ['没有这个岗位']);
    // 要么正常返回 null，要么带着人话报错 —— 不能是挂住
    if (!r.ok) expect(r.error).toBeTruthy();
    else expect(r.data).toBeNull();
  });

  // 改责任等级只有这一条路，理由必填 —— 对着真起来的 sidecar 断言，
  // 而不是对着 usecase：换外壳时被换掉的是外壳那一侧，这一挡得留在 sidecar 里面
  it('claims:set-level 空理由当场拒掉，拒绝的原因是「没写理由」', async () => {
    for (const note of ['', '   ']) {
      const r = await call('claims:set-level', ['claim-anything-001', '负责模块', note]);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain('请填写修改原因');
    }
  });

  it('协议外的通道被当场拒掉', async () => {
    const r = await call('jobs:nonexistent', []);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('没有实现的通道');
  });

  it('反向调用走得通：sidecar 要一个文件，宿主给它', async () => {
    hostCalls.length = 0;
    hostImpl = (ch) => (ch === 'host:pick-file' ? null : undefined);
    const r = await call('drill:pick-md', []);
    expect(hostCalls).toContain('host:pick-file');
    expect(r.ok).toBe(true);
    // 宿主回了 null（用户取消），handler 照约定返回 null
    if (r.ok) expect(r.data).toBeNull();
  });

  // 内置浏览器（DESIGN §4.2 ⑤）：sidecar 经 host:web-* 反过来用外壳的浏览器。
  // 这里的「外壳」把 core 给的脚本交给 DOM 桩去跑 —— 换掉的只有浏览器，桥和入库都是真的
  it('内置浏览器：能力经反向调用问回来；收录眼前这一页走 host:web-eval 落进库', async () => {
    const page = stubPage(bossDetailHtml(), BOSS_DETAIL_URL);
    hostCalls.length = 0;
    hostImpl = (ch, args) => {
      if (ch === 'host:web-capabilities') return { netListen: false, engine: 'DOM 桩', channels: ['host:web-eval'] };
      if (ch === 'host:web-eval') return page.run(args[1] as string) ?? null;
      throw new Error(`没准备 ${ch}`);
    };
    const caps = await call('web:capabilities', []);
    expect(caps.ok && caps.data).toMatchObject({ netListen: false, engine: 'DOM 桩' });

    const r = await call('web:ingest-current', ['t1']);
    expect(r.ok, r.ok ? '' : r.error).toBe(true);
    if (!r.ok) return;
    expect(r.data).toMatchObject({ outcome: 'new_job', company: '某某科技', title: '后端开发工程师' });
    // 只读页面：没开新页、没传文件
    expect(new Set(hostCalls)).toEqual(new Set(['host:web-capabilities', 'host:web-eval']));
    const ctx = await call('web:context', [BOSS_DETAIL_URL]);
    expect(ctx.ok && ctx.data).toMatchObject({ site: 'boss', platformJobId: BOSS_JOB_ID, job: { hasFullJd: true } });
  });

  // 帧格式支持二进制（`__b64`），但**当前没有任何通道用它** ——
  // 唯一用过的是录音的 PCM 分片，而应用内录制已经去掉了（DESIGN §8.5）。
  // 所以这条降级成编解码层的往返：它证明不了「真进程里能过」，
  // 只保证等哪天再有二进制通道时，这一段没有在无人看管的时候烂掉。
  it('帧编解码：二进制走一遍真实的编码、切行、解码还是原样', () => {
    const pcm = Buffer.alloc(3200);
    for (let i = 0; i < 1600; i++) pcm.writeInt16LE(((i * 37) % 2000) - 1000, i * 2);

    const chunks: Buffer[] = [];
    writeFrame(
      { write: (x: string) => chunks.push(Buffer.from(x)) },
      { t: 'notify', ch: 'rec:list' as never, args: encodeArgs([pcm]) },
    );

    let got: Frame | null = null;
    lineSplitter((f) => { got = f; })(Buffer.concat(chunks));
    expect(got).not.toBeNull();

    const back = decodeArgs((got as unknown as { args: unknown[] }).args)[0] as ArrayBuffer;
    expect(Buffer.compare(Buffer.from(back), pcm)).toBe(0);
  });
});
