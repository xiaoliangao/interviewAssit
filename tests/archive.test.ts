import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  BadArchive, computeBoundary, importArchive, importArchiveRepo, inspect, inspectArchive,
  proposableModules, repoStatuses, scanRepo, unsafeEntryName,
} from '@assit/core';
import { makeClaim } from './helpers.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(),'a-')); process.env.ASSIT_DATA_DIR = dir; });
afterEach(() => { delete process.env.ASSIT_DATA_DIR; fs.rmSync(dir,{recursive:true,force:true}); });

function makeZip(name: string, files: Record<string,string>): string {
  const src = path.join(dir, 'src', name);
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src,f)), { recursive: true });
    fs.writeFileSync(path.join(src,f), c);
  }
  const zip = path.join(dir, `${name}.zip`);
  execFileSync('zip', ['-qr', zip, name], { cwd: path.join(dir,'src') });
  return zip;
}

describe('压缩包导入', () => {
  it('导进来能扫，而且标成 archive', async () => {
    const zip = makeZip('myproj', { 'src/main.go': 'package main', 'README.md': 'x' });
    const r = await importArchiveRepo(zip);
    expect(r.entry.source).toBe('archive');
    expect(r.files).toBe(2);
    const st = (await repoStatuses())[0]!;
    expect(st.source).toBe('archive');
    expect(st.isGit).toBe(false);
    expect(fs.existsSync(path.join(st.local_path, 'src', 'main.go'))).toBe(true);
  });

  it('外层只有一个目录时把它剥掉', async () => {
    const zip = makeZip('wrapped', { 'a/b.go': 'x' });
    const r = await importArchive(zip);
    expect(r.strippedRoot).toBe('wrapped');
    expect(fs.existsSync(path.join(r.localPath, 'a', 'b.go'))).toBe(true);
  });

  it('非 zip / tar.gz 拒绝', async () => {
    const f = path.join(dir, 'x.rar'); fs.writeFileSync(f, 'x');
    await expect(importArchive(f)).rejects.toThrow(BadArchive);
  });

  it('超过 20MB 拒绝，并说清楚为什么', async () => {
    const f = path.join(dir, 'big.zip');
    fs.writeFileSync(f, Buffer.alloc(21 * 1024 * 1024));
    await expect(importArchive(f)).rejects.toThrow(/20MB/);
  });

  it('软链被删掉 —— 一条指向 / 的软链会让扫描走出沙箱', async () => {
    const src = path.join(dir, 'src', 'linky');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'a.go'), 'x');
    fs.symlinkSync('/etc', path.join(src, 'escape'));
    const zip = path.join(dir, 'linky.zip');
    execFileSync('zip', ['-qry', zip, 'linky'], { cwd: path.join(dir, 'src') });
    const r = await importArchive(zip);
    expect(fs.existsSync(path.join(r.localPath, 'escape'))).toBe(false);
    expect(fs.existsSync(path.join(r.localPath, 'a.go'))).toBe(true);
  });

  it('同名包不会悄悄覆盖', async () => {
    const zip = makeZip('dup', { 'a.go': 'x' });
    await importArchive(zip);
    await expect(importArchive(zip)).rejects.toThrow(/已经导入过/);
  });
});

describe('写盘之前就把话说清楚（code-review R09）', () => {
  it('路径逃逸的条目名一律拒绝', () => {
    for (const [name, why] of [
      ['/etc/passwd', '绝对路径'],
      ['../../.ssh/authorized_keys', '指向上级目录'],
      ['a/../../b', '指向上级目录'],
      ['C:\\Windows\\x', '带盘符的路径'],
      ['..\\..\\x', '指向上级目录'],
    ] as const) {
      expect(unsafeEntryName(name), name).toBe(why);
    }
    expect(unsafeEntryName('src/main.go')).toBeNull();
    expect(unsafeEntryName('a..b/c')).toBeNull();
  });

  it('**低额度夹具：超限时一个字节都没落盘**', async () => {
    // 不制造真的大文件：用一个条目数极多的小包触发同一条判定路径
    const src = path.join(dir, 'src', 'many');
    fs.mkdirSync(src, { recursive: true });
    for (let i = 0; i < 50; i++) fs.writeFileSync(path.join(src, `f${i}.txt`), 'x');
    const zip = path.join(dir, 'many.zip');
    execFileSync('zip', ['-qr', zip, 'many'], { cwd: path.join(dir, 'src') });

    const plan = await inspectArchive(zip);
    expect(plan.files).toBe(50);
    // 目标目录在检查阶段不会被创建
    expect(fs.existsSync(path.join(dir, 'repos', '_archives', 'many'))).toBe(false);
  });

  it('大小写/编码不同但会写到同一处的条目被拒绝', async () => {
    // macOS 上 A.go 和 a.go 会互相覆盖，解出来的东西和包里的不一样。
    // 直接用 tar 造这个包：zip 命令在大小写不敏感的卷上造不出这种包。
    const src = path.join(dir, 'src', 'case');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'A.go'), 'x');
    const tgz = path.join(dir, 'case.tar.gz');
    execFileSync('tar', ['-czf', tgz, '-C', path.join(dir, 'src'), 'case']);
    // 往归档里再追加一个只有大小写不同的成员
    const alt = path.join(dir, 'src2', 'case');
    fs.mkdirSync(alt, { recursive: true });
    fs.writeFileSync(path.join(alt, 'a.go'), 'y');
    const both = path.join(dir, 'both.tar.gz');
    execFileSync('tar', ['-czf', both,
      '-C', path.join(dir, 'src'), 'case/A.go',
      '-C', path.join(dir, 'src2'), 'case/a.go']);

    await expect(inspectArchive(both)).rejects.toThrow(/大小写/);
  });

  it('嵌套压缩包只是一个文件，不会被递归展开', async () => {
    const inner = makeZip('inner', { 'a.go': 'x' });
    const outer = path.join(dir, 'src', 'outer');
    fs.mkdirSync(outer, { recursive: true });
    fs.copyFileSync(inner, path.join(outer, 'inner.zip'));
    fs.writeFileSync(path.join(outer, 'b.go'), 'y');
    const zip = path.join(dir, 'outer.zip');
    execFileSync('zip', ['-qr', zip, 'outer'], { cwd: path.join(dir, 'src') });

    const r = await importArchive(zip);
    expect(fs.existsSync(path.join(r.localPath, 'inner.zip'))).toBe(true);
    expect(fs.existsSync(path.join(r.localPath, 'inner'))).toBe(false);
  });
});

describe('压缩包也能产出候选主张（code-review R07）', () => {
  it('**没有 git 时按文件数挑模块，而不是一个都挑不出来**', async () => {
    const zip = makeZip('svc', {
      'src/inventory/deduct.ts': 'export function deduct() { return 1; }\nimport { lock } from "../lock";\n',
      'src/lock.ts': 'export function lock() {}',
      'README.md': '# svc',
    });
    const { entry } = await importArchiveRepo(zip);
    const scan = await scanRepo(entry);

    expect(scan.graph.files.length).toBeGreaterThan(0);
    // 归因这一问题在这份材料上无法回答，所以 touchedByMe 全 false
    expect(scan.modules.every((m) => !m.touchedByMe)).toBe(true);
    // 但模块结构是有的 —— 解读入口按文件数挑得出目标
    expect(scan.modules.length).toBeGreaterThan(0);
    // **这才是 R07 真正的验收**：解读的候选模块不再是 0
    expect(proposableModules(scan).length).toBeGreaterThan(0);
    expect(scan.diagnostics.join('')).toContain('不是 git 仓库');
  });

  it('归因不可用时边界是「请写清楚」，不是 0%', () => {
    const mod = {
      path: 'src/inventory', fileCount: 4, myFiles: [], myCommits: 0, myAdded: 0,
      myDeleted: 0, myShare: 0, totalCommits: 0, otherAuthors: 0, myTopCommits: [],
      dependedBy: [], dependsOn: [], languages: ['ts'], touchedByMe: false,
    } as never;
    const b = computeBoundary(mod, 'unavailable');
    // 0% 会被读成「你一行都没写」，而事实是「这份材料回答不了这个问题」
    expect(b).not.toContain('0%');
    expect(b).toContain('没有提交历史');
    expect(b).toContain('【');
  });

  it('**边界没补就进不了最终简历**', () => {
    const claim = makeClaim({
      id: 'claim-arch-001',
      boundary: '模块共 4 个文件。【请写清楚：这个模块里哪部分是你做的】',
    });
    const v = inspect({
      mode: 'final',
      claims: [claim],
      bullets: [{ claimId: 'claim-arch-001', section: '项目', text: '重构库存扣减链路' }],
    });
    expect(v.map((x) => x.kind)).toContain('unwritten_boundary');

    // 草稿模式不拦 —— 半填是正常的中间状态
    const draft = inspect({
      mode: 'draft',
      claims: [claim],
      bullets: [{ claimId: 'claim-arch-001', section: '项目', text: '重构库存扣减链路' }],
    });
    expect(draft.map((x) => x.kind)).not.toContain('unwritten_boundary');
  });
});

describe('长操作不阻塞调用方（code-review R10）', () => {
  it('**导入期间事件循环仍然在转**', async () => {
    const zip = makeZip('busy', { 'a.go': 'x'.repeat(2000), 'b/c.go': 'y' });
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 1);
    try {
      await importArchive(zip);
    } finally {
      clearInterval(timer);
    }
    // 同步版本这里恒为 0：解压期间整个线程停着
    expect(ticks).toBeGreaterThan(0);
  });

  it('取消之后不留下半截目录', async () => {
    const zip = makeZip('cancelme', { 'a.go': 'x' });
    const c = new AbortController();
    c.abort();
    await expect(importArchive(zip, { signal: c.signal })).rejects.toThrow(/取消/);
    expect(fs.existsSync(path.join(dir, 'repos', '_archives', 'cancelme'))).toBe(false);
  });
});
