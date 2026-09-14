import { detectBackend, deletePassword, getPassword, setPassword, type KeychainBackend } from '../util/keychain.js';
import { run } from '../util/proc.js';

/**
 * 列出你自己 GitHub 上的仓库，好在界面里挑，而不是手打地址。
 *
 * ## 三档，按可用性自动降级
 *
 * | 档 | 需要什么 | 我们持有的凭据 | 看得到私有仓库 |
 * |---|---|---|---|
 * | `gh` | 本机装了 `gh` 并登录过 | **零** | 是 |
 * | `pat` | 你建一个 token 粘进来 | token 在钥匙串 | 是 |
 * | `anonymous` | 档案里填了 GitHub 地址 | 零 | 否 |
 *
 * **`gh` 优先不是因为它更方便，是因为它更安全**：token 留在 gh 那边，
 * 这个应用连碰都不碰。有 gh 却去用 PAT，等于白白多保管一份凭据。
 *
 * ## 不做 OAuth
 *
 * Device Flow 技术上可行（不需要 client_secret），但它要求注册一个
 * OAuth App 并分发 client_id —— 多一样要维护的东西，而换来的能力和 PAT
 * 完全一样。GitHub 的细粒度 PAT 还能精确到「只读某几个仓库」，
 * 比 OAuth 的 scope 粒度更细。
 *
 * ## token 只进钥匙串
 *
 * 钥匙串不可用时**拒绝保存**，不退化成明文文件（同 `util/keychain.ts`）。
 * 也不写进 `repos.yaml`、不进数据库、不进日志、不出现在任何错误信息里 ——
 * 带凭据的仓库地址（`https://user:token@…`）同样一律拒绝，理由是一样的：
 * 那个文件会被备份、被同步到云盘、在你打包日志找人排查时一起出去。
 */

const PAT_ACCOUNT = 'github:pat';
const API = 'https://api.github.com';

export type GhTier = 'gh' | 'pat' | 'anonymous' | 'none';

export interface GhRepo {
  fullName: string;
  description: string | null;
  isPrivate: boolean;
  language: string | null;
  updatedAt: string;
  url: string;
  /** 已经接进来了吗（由调用方比对 repos.yaml 填） */
  imported?: boolean;
}

export interface GhStatus {
  tier: GhTier;
  available: boolean;
  login: string | null;
  /** 这一档看得到私有仓库吗。**界面要说出来** —— 只列出公开仓库时，
   *  人会以为自己那个私有项目不见了 */
  canSeePrivate: boolean;
  /** 用不了的原因，能用时为 null。是给人看的，不是错误码 */
  reason: string | null;
  /** 钥匙串能不能用。决定「粘一个 PAT」这条路通不通 */
  keychain: KeychainBackend;
  /** 钥匙串里已经有 token 了吗。**不返回 token 本身** */
  hasToken: boolean;
  /** 匿名档剩余的调用次数（GitHub 匿名限流 60/小时） */
  rateRemaining: number | null;
}

// ── token 的存取。**只进钥匙串** ──────────────────────────────────────────

export class BadToken extends Error {}

/**
 * 存一个 PAT。
 *
 * 存之前先拿它调一次 `GET /user`：一个存下来才发现无效的 token，
 * 会让人在「为什么列不出仓库」上浪费半小时，而真正的原因是他复制时少了一位。
 */
export async function saveToken(token: string): Promise<{ login: string }> {
  const t = token.trim();
  if (!t) throw new BadToken('token 是空的。');
  // GitHub 的两种前缀：ghp_（经典）、github_pat_（细粒度）。
  // 不把这条做成硬校验 —— GitHub 改过一次前缀，写死会在下次改名时误拒。
  if (!/^gh[pousr]_|^github_pat_/.test(t)) {
    throw new BadToken(
      '这看起来不像 GitHub 的 token（通常以 ghp_ 或 github_pat_ 开头）。\n' +
        '  在 github.com/settings/personal-access-tokens 建一个细粒度 token，\n' +
        '  权限给到「Contents: Read-only」就够了，仓库范围选你要接进来的那几个。',
    );
  }
  if (detectBackend() === 'none') {
    throw new BadToken(
      '系统钥匙串用不了，所以这个 token 没有地方安全存放。**不会退化成明文文件。**\n' +
        '  Linux 装一下：apt install libsecret-tools\n' +
        '  或者装 GitHub CLI（gh）—— 那条路我们一行凭据都不经手，更好。',
    );
  }

  const me = await apiJson<{ login: string }>('/user', t);
  if (!me.ok) {
    throw new BadToken(
      me.status === 401
        ? 'GitHub 拒绝了这个 token（401）。它可能填错了、过期了，或者被撤销了。'
        : `验证 token 时 GitHub 返回 ${me.status}。${me.message}`,
    );
  }
  setPassword(PAT_ACCOUNT, t);
  return { login: me.data.login };
}

export function forgetToken(): boolean {
  return deletePassword(PAT_ACCOUNT);
}

/** 钥匙串里有没有。**刻意不导出读取 token 的函数** —— 它只在这个文件里用。 */
export function hasToken(): boolean {
  return getPassword(PAT_ACCOUNT) !== null;
}

function token(): string | null {
  return getPassword(PAT_ACCOUNT);
}

// ── HTTP ─────────────────────────────────────────────────────────────────

interface ApiOk<T> {
  ok: true;
  status: number;
  data: T;
  rateRemaining: number | null;
}
interface ApiErr {
  ok: false;
  status: number;
  message: string;
  rateRemaining: number | null;
}

/**
 * 发请求的那一下，做成可注入的（同 `util/keychain.ts` 的 `KeychainRunner`）。
 *
 * 不是为了「可测试性」这个抽象理由：一个每次 `pnpm test` 都真打
 * api.github.com 的单测，会占掉匿名档共享的 60 次/小时额度，
 * 而且在没网的机器上会挂。
 */
export type Fetcher = typeof fetch;
let fetcher: Fetcher = (...a) => fetch(...a);

/** 只给测试用。传 null 恢复成真的 fetch。 */
export function setFetcher(f: Fetcher | null): void {
  fetcher = f ?? ((...a) => fetch(...a));
}

/**
 * 调一次 GitHub API。
 *
 * **错误信息里绝不回显 token**：这个函数的返回值会一路走到界面和日志上。
 */
async function apiJson<T>(path: string, pat: string | null): Promise<ApiOk<T> | ApiErr> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'assit-interview',
  };
  if (pat) headers.Authorization = `Bearer ${pat}`;

  let res: Response;
  try {
    res = await fetcher(`${API}${path}`, { headers });
  } catch (e) {
    return { ok: false, status: 0, message: `连不上 GitHub：${(e as Error).message}`, rateRemaining: null };
  }
  const remainRaw = res.headers.get('x-ratelimit-remaining');
  const rateRemaining = remainRaw === null ? null : Number(remainRaw);

  if (!res.ok) {
    let message = '';
    try {
      const body = (await res.json()) as { message?: string };
      message = body.message ?? '';
    } catch {
      /* 有些错误返回的不是 JSON */
    }
    if (res.status === 403 && rateRemaining === 0) {
      message =
        '匿名调用的额度用完了（GitHub 限 60 次/小时）。等一小时，' +
        '或者粘一个 token 进来 —— 有 token 的额度是 5000 次/小时。';
    }
    return { ok: false, status: res.status, message, rateRemaining };
  }
  return { ok: true, status: res.status, data: (await res.json()) as T, rateRemaining };
}

// ── gh 这一档 ────────────────────────────────────────────────────────────

async function ghLogin(): Promise<string | null> {
  const v = await run('gh', ['--version'], { timeoutMs: 5000 });
  if (!v.ok) return null;
  const who = await run('gh', ['api', 'user', '--jq', '.login'], { timeoutMs: 10_000 });
  return who.ok ? who.stdout.trim() || null : null;
}

// ── 匿名这一档：用户名从档案里的 GitHub 地址取 ────────────────────────────

/**
 * 从档案里填的 GitHub 地址里抠出用户名。
 *
 * 不新加一个「GitHub 用户名」设置项：档案里已经有这一栏了（它会被照抄进
 * 网申表单），再要一遍等于让人填两次同一个东西，还会出现两处不一致。
 */
export function loginFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = /github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})/.exec(url.trim());
  return m?.[1] ?? null;
}

// ── 状态 ─────────────────────────────────────────────────────────────────

export interface GhStatusOptions {
  /** 档案里的 GitHub 地址，匿名档要用 */
  profileGithub?: string | null;
}

export async function ghStatus(opts: GhStatusOptions = {}): Promise<GhStatus> {
  const keychain = detectBackend();
  const tokenPresent = hasToken();

  // 1) gh 优先 —— 这一档我们一行凭据都不经手
  const gh = await ghLogin();
  if (gh) {
    return {
      tier: 'gh',
      available: true,
      login: gh,
      canSeePrivate: true,
      reason: null,
      keychain,
      hasToken: tokenPresent,
      rateRemaining: null,
    };
  }

  // 2) PAT
  if (tokenPresent) {
    const me = await apiJson<{ login: string }>('/user', token());
    if (me.ok) {
      return {
        tier: 'pat',
        available: true,
        login: me.data.login,
        canSeePrivate: true,
        reason: null,
        keychain,
        hasToken: true,
        rateRemaining: me.rateRemaining,
      };
    }
    return {
      tier: 'none',
      available: false,
      login: null,
      canSeePrivate: false,
      reason:
        me.status === 401
          ? '钥匙串里的 token 被 GitHub 拒绝了（401）—— 过期或被撤销了。删掉重新粘一个。'
          : `用 token 调 GitHub 失败（${me.status}）。${me.message}`,
      keychain,
      hasToken: true,
      rateRemaining: me.rateRemaining,
    };
  }

  // 3) 匿名：只看得到公开仓库
  const login = loginFromUrl(opts.profileGithub);
  if (login) {
    return {
      tier: 'anonymous',
      available: true,
      login,
      canSeePrivate: false,
      // 这句必须说出来。只列公开仓库时，人会以为自己那个私有项目不见了，
      // 然后去查是不是同步坏了 —— 而真相是这一档本来就看不到。
      reason: `没装 gh，也没存 token，所以只列 ${login} 的**公开**仓库。私有的看不到。`,
      keychain,
      hasToken: false,
      rateRemaining: null,
    };
  }

  return {
    tier: 'none',
    available: false,
    login: null,
    canSeePrivate: false,
    reason:
      '三条路都不通：没装 GitHub CLI（gh）、钥匙串里没有 token、档案里也没填 GitHub 地址。\n' +
      '  任选一条：装 gh 并 `gh auth login`（最好，凭据不经我们的手）；' +
      '粘一个细粒度 PAT；或者在档案里填上你的 GitHub 地址（只能看到公开仓库）。\n' +
      '  都不做也行 —— 手打仓库地址那条路一直都在。',
    keychain,
    hasToken: false,
    rateRemaining: null,
  };
}

// ── 列仓库 ───────────────────────────────────────────────────────────────

interface RawRepo {
  full_name?: string;
  nameWithOwner?: string;
  description?: string | null;
  private?: boolean;
  isPrivate?: boolean;
  language?: string | null;
  primaryLanguage?: { name?: string } | null;
  updated_at?: string;
  updatedAt?: string;
  html_url?: string;
  url?: string;
}

function normalize(x: RawRepo): GhRepo {
  return {
    fullName: String(x.full_name ?? x.nameWithOwner ?? ''),
    description: x.description ?? null,
    isPrivate: Boolean(x.private ?? x.isPrivate),
    language: x.language ?? x.primaryLanguage?.name ?? null,
    updatedAt: String(x.updated_at ?? x.updatedAt ?? ''),
    url: String(x.html_url ?? x.url ?? ''),
  };
}

/**
 * 你名下的仓库，按最近更新排。
 *
 * 只列你自己的（`affiliation=owner`）：组织里那些动辄上千个的仓库铺进来
 * 只会让这张表没法看，而你要接的几乎一定是自己写的那几个。
 */
export async function listMyRepos(limit = 100, opts: GhStatusOptions = {}): Promise<GhRepo[]> {
  const n = Math.min(Math.max(limit, 1), 300);
  const st = await ghStatus(opts);

  if (st.tier === 'gh') {
    const r = await run('gh', [
      'repo', 'list',
      '--limit', String(n),
      '--json', 'nameWithOwner,description,isPrivate,primaryLanguage,updatedAt,url',
    ], { timeoutMs: 30_000 });
    if (!r.ok) throw new Error(`gh repo list 失败：${r.stderr.trim().slice(0, 200) || '未知错误'}`);
    try {
      return (JSON.parse(r.stdout) as RawRepo[]).map(normalize);
    } catch {
      throw new Error('gh 返回的不是合法 JSON —— 版本太老？试试 `gh --version`（需要 2.x）');
    }
  }

  if (st.tier === 'pat') {
    const r = await apiJson<RawRepo[]>(
      `/user/repos?affiliation=owner&sort=updated&per_page=${Math.min(n, 100)}`,
      token(),
    );
    if (!r.ok) throw new Error(`GitHub 返回 ${r.status}。${r.message}`);
    return r.data.map(normalize);
  }

  if (st.tier === 'anonymous') {
    const r = await apiJson<RawRepo[]>(
      `/users/${st.login}/repos?sort=updated&per_page=${Math.min(n, 100)}`,
      null,
    );
    if (!r.ok) throw new Error(`GitHub 返回 ${r.status}。${r.message}`);
    return r.data.map(normalize);
  }

  throw new Error(st.reason ?? '列不出仓库。');
}

/**
 * 克隆私有仓库时给 git 用的凭据。
 *
 * **token 走环境变量，不走 argv，也不进 URL。**
 *
 *   - 进 URL（`https://x:token@github.com/…`）的话，`git clone` 会把它写进
 *     `.git/config`，于是一个明文 token 永久留在磁盘上。这正是我们拒绝
 *     带凭据仓库地址的原因，自己当然也不能这么干。
 *   - 进 argv（`git -c http.extraHeader=…`）的话，同机任何进程 `ps` 一下
 *     就能看到。`/proc/PID/cmdline` 是全局可读的。
 *   - 走 `GIT_CONFIG_*` 环境变量：`/proc/PID/environ` 只有属主读得到，
 *     而且进程一退出就没了。
 *
 * 返回 null 表示这一档没有可用凭据（gh 档由 `gh` 自己处理，匿名档只能克隆公开仓库）。
 */
export function gitAuthEnv(): NodeJS.ProcessEnv | null {
  const t = token();
  if (!t) return null;
  const basic = Buffer.from(`x-access-token:${t}`).toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    // 避免 git 在凭据不对时弹交互式提示把进程挂死
    GIT_TERMINAL_PROMPT: '0',
  };
}
