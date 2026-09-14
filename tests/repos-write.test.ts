import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BadRepoRef,
  addLocalRepo,
  loadReposOnly,
  parseRepoRef,
  removeRepo,
  repoStatuses,
  scaffold,
  updateRepo,
} from '@assit/core';

let dir: string;
let repo: string;

/** 造一个真的 git 仓库：归因这一层没有 git 就什么都验不了。 */
function makeRepo(where: string, commits: { email: string; name: string; file: string }[]): void {
  fs.mkdirSync(where, { recursive: true });
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: where, stdio: 'ignore' });
  };
  git('init', '-q');
  git('config', 'user.email', 'seed@example.com');
  git('config', 'user.name', 'Seed');
  git('config', 'commit.gpgsign', 'false');
  for (const c of commits) {
    fs.writeFileSync(path.join(where, c.file), `${Math.random()}\n`, 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: where, stdio: 'ignore' });
    execFileSync('git', ['commit', '-q', '-m', `edit ${c.file}`], {
      cwd: where,
      stdio: 'ignore',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: c.name, GIT_AUTHOR_EMAIL: c.email,
        GIT_COMMITTER_NAME: c.name, GIT_COMMITTER_EMAIL: c.email,
      },
    });
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-repos-'));
  process.env.ASSIT_DATA_DIR = dir;
  repo = path.join(dir, 'src', 'order-service');
  makeRepo(repo, [
    { email: 'me@company.com', name: '我', file: 'a.go' },
    { email: 'me@company.com', name: '我', file: 'b.go' },
    { email: 'other@company.com', name: '同事', file: 'c.go' },
  ]);
});
afterEach(() => {
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('仓库地址：人手边有什么就认什么', () => {
  it('浏览器地址栏、克隆对话框、SSH、Go 写法、gh 写法都认', () => {
    for (const raw of [
      'https://github.com/org/order-service',
      'https://github.com/org/order-service.git',
      'https://github.com/org/order-service/',
      'git@github.com:org/order-service.git',
      'github.com/org/order-service',
      'org/order-service',
    ]) {
      expect(parseRepoRef(raw).fullName, raw).toBe('org/order-service');
    }
  });

  it('自建 GitLab 也认，host 跟着地址走', () => {
    const r = parseRepoRef('https://git.company.cn/infra/gateway');
    expect(r.host).toBe('git.company.cn');
    expect(r.cloneUrl).toBe('https://git.company.cn/infra/gateway.git');
  });

  it('**地址里带 token 的直接拒绝**', () => {
    // repos.yaml 是明文文件。往里写 token 等于把凭据落盘，
    // 而这个项目的规矩是凭据只进系统钥匙串。
    expect(() => parseRepoRef('https://user:ghp_xxx@github.com/org/name.git')).toThrow(BadRepoRef);
    expect(() => parseRepoRef('https://user:ghp_xxx@github.com/org/name.git')).toThrow(/凭据|token/);
  });

  it('看不懂的地址报错说清楚支持哪几种，而不是瞎猜一个', () => {
    expect(() => parseRepoRef('随便写点什么')).toThrow(/看不懂/);
    expect(() => parseRepoRef('')).toThrow(BadRepoRef);
  });
});

describe('登记一个本地仓库', () => {
  it('写进 repos.yaml，默认 private', async () => {
    const e = await addLocalRepo({ localPath: repo });
    // 默认选安全的那一侧：visibility 决定代码能不能发给云端模型，
    // 默认宽松意味着某天漏改一次就把公司代码发出去了
    expect(e.visibility).toBe('private');
    expect(loadReposOnly().repos).toHaveLength(1);
    expect(loadReposOnly().repos[0]!.local_path).toBe(repo);
  });

  it('不是 git 仓库就拒绝，并说清楚为什么', async () => {
    const plain = path.join(dir, 'not-a-repo');
    fs.mkdirSync(plain);
    await expect(addLocalRepo({ localPath: plain })).rejects.toThrow(/不是一个 git 仓库/);
  });

  it('目录不存在也拒绝', async () => {
    await expect(addLocalRepo({ localPath: path.join(dir, 'nope') })).rejects.toThrow(BadRepoRef);
  });

  it('同一个路径再登记一次是更新，不是加第二条', async () => {
    await addLocalRepo({ localPath: repo, visibility: 'private' });
    await addLocalRepo({ localPath: repo, visibility: 'nda' });
    const rows = loadReposOnly().repos;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.visibility).toBe('nda');
  });

  it('authors 不填就是空的 —— 不去猜', async () => {
    // 猜错一个身份比空着更糟：空着你会去填，猜错了你以为已经配好了，
    // 然后对着一份空的归因结果纳闷为什么没有候选主张
    expect((await addLocalRepo({ localPath: repo })).authors).toEqual([]);
  });

  it('保留 repos.yaml 里的注释 —— 那里写着为什么 visibility 是硬约束', async () => {
    scaffold(false, ['repos']);
    await addLocalRepo({ localPath: repo });
    const text = fs.readFileSync(path.join(dir, 'facts', 'repos.yaml'), 'utf8');
    expect(text).toContain('# 项目解析要扫的仓库');
    expect(text).toContain('order-service');
  });
});

describe('归因命中数：authors 填错是这条链路最常见的静默失败', () => {
  it('没填 authors 时明明白白是 0，而不是「扫描成功」', async () => {
    await addLocalRepo({ localPath: repo });
    const s = (await repoStatuses())[0]!;
    expect(s.myCommits).toBe(0);
    expect(s.totalCommits).toBe(3);
    // 同时给出该填什么
    expect(s.identities.map((i) => i.identity).join(' ')).toContain('me@company.com');
  });

  it('填对了就数得出来', async () => {
    await addLocalRepo({ localPath: repo, authors: ['me@company.com'] });
    expect((await repoStatuses())[0]!.myCommits).toBe(2);
  });

  it('路径没了也不炸，如实报出来', async () => {
    await addLocalRepo({ localPath: repo });
    fs.rmSync(repo, { recursive: true, force: true });
    const s = (await repoStatuses())[0]!;
    expect(s.exists).toBe(false);
    expect(s.isGit).toBe(false);
    expect(s.myCommits).toBe(0);
  });
});

describe('改与删', () => {
  it('改 visibility 和 authors', async () => {
    const e = await addLocalRepo({ localPath: repo });
    const u = updateRepo(e.full_name, { visibility: 'public', authors: ['me@company.com'] });
    expect(u.visibility).toBe('public');
    expect((await repoStatuses())[0]!.myCommits).toBe(2);
  });

  it('visibility 只能是那三档', async () => {
    const e = await addLocalRepo({ localPath: repo });
    expect(() => updateRepo(e.full_name, { visibility: 'internal' as never })).toThrow(BadRepoRef);
  });

  it('移除只动 repos.yaml，不删本地文件', async () => {
    const e = await addLocalRepo({ localPath: repo });
    expect(removeRepo(e.full_name)).toBe(true);
    expect(loadReposOnly().repos).toHaveLength(0);
    expect(fs.existsSync(repo)).toBe(true);
    expect(removeRepo(e.full_name)).toBe(false);
  });
});
