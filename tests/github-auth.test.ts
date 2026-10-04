import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BadToken,
  gitAuthEnv,
  loginFromUrl,
  saveToken,
  setFetcher,
  setSecret,
  useLegacyKeychain,
} from '../packages/core/src/index.js';

/**
 * GitHub 接入的测试。
 *
 * 这一块的全部风险在一个地方：token 会不会漏到不该在的地方。
 * 漏出去的形态有好几种，而它们都不会报错：
 *
 *   - 进 URL → `git clone` 把它写进 `.git/config`，永久留在磁盘上
 *   - 进 argv → 同机任何进程 `ps` 一下就能看到（`/proc/PID/cmdline` 全局可读）
 *   - 进错误信息 → 一路走到界面和日志，然后被贴进 issue 里
 *
 * 所以这里测的主要是「它没出现在哪」。
 */

/** 形状合法但无效的 token。用它走「GitHub 拒绝了」那条路 */
const SHAPED = 'ghp_this_one_is_bogus_but_shaped_right_0000000000';

// 不打真网络：每次 pnpm test 都调一次 api.github.com，会占掉匿名档
// 共享的 60 次/小时额度，而且没网的机器上会挂。
// 也不碰真的数据目录和钥匙串：token 存在数据目录的密钥文件里，读一下就可能触发搬家（2026-10-04 真碰过一次）
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-gh-'));
  process.env.ASSIT_DATA_DIR = dir;
  useLegacyKeychain({ read: () => null, remove: () => undefined });
});
afterEach(() => {
  setFetcher(null);
  useLegacyKeychain(null);
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

function reject401(): void {
  setFetcher(async () =>
    new Response(JSON.stringify({ message: 'Bad credentials' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

describe('token 的形态校验：拒绝在验证前就落盘', () => {
  it('空 token 直接拒', async () => {
    await expect(saveToken('   ')).rejects.toThrow(BadToken);
  });

  it('不像 GitHub token 的东西会被拦下，并说清去哪儿建', async () => {
    let msg = '';
    try {
      await saveToken('hunter2');
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('personal-access-tokens');
    // 要说清权限给到哪一档就够 —— 不说的话人会习惯性给 full repo 权限
    expect(msg).toContain('Contents: Read-only');
  });

  it('GitHub 拒绝时，报错信息里不回显 token 本身', async () => {
    // 一个一路走到界面和日志、最后被贴进 issue 的错误信息，不该带着凭据
    reject401();
    let msg = '';
    try {
      await saveToken(SHAPED);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('401');
    expect(msg).not.toContain(SHAPED);
    expect(msg).not.toContain('ghp_');
  });

  it('401 的说法要能行动 —— 「验证失败」帮不上任何忙', async () => {
    reject401();
    let msg = '';
    try {
      await saveToken(SHAPED);
    } catch (e) {
      msg = (e as Error).message;
    }
    // 要说出可能的三种原因，人才知道下一步做什么
    expect(msg).toMatch(/填错|过期|撤销/);
  });
});

describe('git 凭据：不进 URL，不进 argv', () => {
  it('没有 token 时返回 null —— 不构造一个空的 Authorization 头', () => {
    // 给 git 发一个 `Authorization: Basic <空>` 会得到一个跟真实原因毫无关系的 401
    expect(gitAuthEnv()).toBeNull();
  });

  it('有 token 时：凭据走 GIT_CONFIG_* 环境变量，不是可以被 ps 看到的 argv；关掉交互式提示', () => {
    setSecret('github:pat', SHAPED);
    const env = gitAuthEnv()!;
    expect(env.GIT_CONFIG_COUNT).toBe('1');
    expect(env.GIT_CONFIG_KEY_0).toBe('http.https://github.com/.extraheader');
    expect(env.GIT_CONFIG_VALUE_0).toMatch(/^Authorization: Basic /);
    expect(env.GIT_CONFIG_VALUE_0).not.toContain(SHAPED);
    // 桌面端里 git 等待输入 = 整个界面无响应
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(Object.keys(env).every((k) => k.startsWith('GIT_'))).toBe(true);
  });
});

describe('匿名档的用户名从档案里的 GitHub 地址取', () => {
  it('认得出常见写法', () => {
    expect(loginFromUrl('https://github.com/octocat')).toBe('octocat');
    expect(loginFromUrl('http://github.com/octocat/')).toBe('octocat');
    expect(loginFromUrl('github.com/octo-cat')).toBe('octo-cat');
    expect(loginFromUrl('https://github.com/octocat/some-repo')).toBe('octocat');
  });

  it('认不出来就是 null，不猜', () => {
    // 猜错一个用户名的后果是列出别人的仓库，然后你以为自己的项目丢了
    expect(loginFromUrl('https://gitlab.com/octocat')).toBeNull();
    expect(loginFromUrl('')).toBeNull();
    expect(loginFromUrl(null)).toBeNull();
    expect(loginFromUrl('我的主页')).toBeNull();
  });

  it('不会把 github.com 本身当成用户名', () => {
    expect(loginFromUrl('https://github.com/')).toBeNull();
    expect(loginFromUrl('https://github.com')).toBeNull();
  });
});

describe('token 不会出现在仓库登记里', () => {
  it('带凭据的仓库地址仍然一律拒绝', async () => {
    // 我们自己开始持有 token 了，但这条不放宽：repos.yaml 是明文文件，
    // 它会被备份、被同步到云盘、在打包日志找人排查时一起出去
    const { parseRepoRef } = await import('../packages/core/src/index.js');
    expect(() => parseRepoRef('https://user:ghp_secret@github.com/o/r')).toThrow();
  });
});
