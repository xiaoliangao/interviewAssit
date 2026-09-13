import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { BadArchive, importArchive, importArchiveRepo, repoStatuses } from '@assit/core';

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
