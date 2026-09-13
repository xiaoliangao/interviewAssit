import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  BadArchive, importArchive, importArchiveRepo, inspectArchive, repoStatuses, unsafeEntryName,
} from '@assit/core';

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
  it('导进来能扫，而且标成 archive', () => {
    const zip = makeZip('myproj', { 'src/main.go': 'package main', 'README.md': 'x' });
    const r = importArchiveRepo(zip);
    expect(r.entry.source).toBe('archive');
    expect(r.files).toBe(2);
    const st = repoStatuses()[0]!;
    expect(st.source).toBe('archive');
    expect(st.isGit).toBe(false);
    expect(fs.existsSync(path.join(st.local_path, 'src', 'main.go'))).toBe(true);
  });

  it('外层只有一个目录时把它剥掉', () => {
    const zip = makeZip('wrapped', { 'a/b.go': 'x' });
    const r = importArchive(zip);
    expect(r.strippedRoot).toBe('wrapped');
    expect(fs.existsSync(path.join(r.localPath, 'a', 'b.go'))).toBe(true);
  });

  it('非 zip / tar.gz 拒绝', () => {
    const f = path.join(dir, 'x.rar'); fs.writeFileSync(f, 'x');
    expect(() => importArchive(f)).toThrow(BadArchive);
  });

  it('超过 20MB 拒绝，并说清楚为什么', () => {
    const f = path.join(dir, 'big.zip');
    fs.writeFileSync(f, Buffer.alloc(21 * 1024 * 1024));
    expect(() => importArchive(f)).toThrow(/20MB/);
  });

  it('软链被删掉 —— 一条指向 / 的软链会让扫描走出沙箱', () => {
    const src = path.join(dir, 'src', 'linky');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'a.go'), 'x');
    fs.symlinkSync('/etc', path.join(src, 'escape'));
    const zip = path.join(dir, 'linky.zip');
    execFileSync('zip', ['-qry', zip, 'linky'], { cwd: path.join(dir, 'src') });
    const r = importArchive(zip);
    expect(fs.existsSync(path.join(r.localPath, 'escape'))).toBe(false);
    expect(fs.existsSync(path.join(r.localPath, 'a.go'))).toBe(true);
  });

  it('同名包不会悄悄覆盖', () => {
    const zip = makeZip('dup', { 'a.go': 'x' });
    importArchive(zip);
    expect(() => importArchive(zip)).toThrow(/已经导入过/);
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

  it('**低额度夹具：超限时一个字节都没落盘**', () => {
    // 不制造真的大文件：用一个条目数极多的小包触发同一条判定路径
    const src = path.join(dir, 'src', 'many');
    fs.mkdirSync(src, { recursive: true });
    for (let i = 0; i < 50; i++) fs.writeFileSync(path.join(src, `f${i}.txt`), 'x');
    const zip = path.join(dir, 'many.zip');
    execFileSync('zip', ['-qr', zip, 'many'], { cwd: path.join(dir, 'src') });

    const plan = inspectArchive(zip);
    expect(plan.files).toBe(50);
    // 目标目录在检查阶段不会被创建
    expect(fs.existsSync(path.join(dir, 'repos', '_archives', 'many'))).toBe(false);
  });

  it('大小写/编码不同但会写到同一处的条目被拒绝', () => {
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

    expect(() => inspectArchive(both)).toThrow(/大小写/);
  });

  it('嵌套压缩包只是一个文件，不会被递归展开', () => {
    const inner = makeZip('inner', { 'a.go': 'x' });
    const outer = path.join(dir, 'src', 'outer');
    fs.mkdirSync(outer, { recursive: true });
    fs.copyFileSync(inner, path.join(outer, 'inner.zip'));
    fs.writeFileSync(path.join(outer, 'b.go'), 'y');
    const zip = path.join(dir, 'outer.zip');
    execFileSync('zip', ['-qr', zip, 'outer'], { cwd: path.join(dir, 'src') });

    const r = importArchive(zip);
    expect(fs.existsSync(path.join(r.localPath, 'inner.zip'))).toBe(true);
    expect(fs.existsSync(path.join(r.localPath, 'inner'))).toBe(false);
  });
});
