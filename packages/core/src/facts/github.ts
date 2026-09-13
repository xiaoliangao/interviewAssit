import { run } from '../util/proc.js';

/**
 * 列出你自己 GitHub 上的仓库，好在界面里挑，而不是手打地址。
 *
 * **仍然不做 OAuth**（DESIGN §5.5）：借的是你本机 `gh` 已经登录的身份。
 * 这条路把「接一个私有仓库」从「去设置里建个 token，复制粘贴」
 * 变成「点一下」，而我们一行凭据都不经手。
 *
 * 没装 `gh` 不是错误，是一种状态：手打地址那条路一直都在。
 * 所以这里返回「为什么不能用」，而不是抛异常 —— 界面要拿它写提示。
 */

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
  available: boolean;
  /** 不能用的原因，能用时为 null。是给人看的，不是错误码 */
  reason: string | null;
  login: string | null;
}

export async function ghStatus(): Promise<GhStatus> {
  const v = await run('gh', ['--version'], { timeoutMs: 5000 });
  if (!v.ok) {
    return {
      available: false,
      login: null,
      reason: '没装 GitHub CLI（gh）。装上并 `gh auth login` 之后就能在这里直接选仓库；' +
        '不装也行 —— 手打仓库地址那条路一直都在。',
    };
  }
  const who = await run('gh', ['api', 'user', '--jq', '.login'], { timeoutMs: 10_000 });
  if (!who.ok) {
    return {
      available: false,
      login: null,
      reason: `gh 还没登录（\`gh auth login\`）。${who.stderr.trim().slice(0, 120)}`,
    };
  }
  return { available: true, login: who.stdout.trim() || null, reason: null };
}

/**
 * 你名下的仓库，按最近更新排。
 *
 * 只列你自己的（`--affiliation owner`）：组织里那些动辄上千个的仓库
 * 铺进来只会让这张表没法看，而你要接的几乎一定是自己写的那几个。
 */
export async function listMyRepos(limit = 100): Promise<GhRepo[]> {
  const r = await run('gh', [
    'repo', 'list',
    '--limit', String(Math.min(Math.max(limit, 1), 300)),
    '--json', 'nameWithOwner,description,isPrivate,primaryLanguage,updatedAt,url',
  ], { timeoutMs: 30_000 });
  if (!r.ok) throw new Error(`gh repo list 失败：${r.stderr.trim().slice(0, 200) || '未知错误'}`);
  let rows: Record<string, any>[];
  try {
    rows = JSON.parse(r.stdout) as Record<string, any>[];
  } catch {
    throw new Error('gh 返回的不是合法 JSON —— 版本太老？试试 `gh --version`（需要 2.x）');
  }
  return rows.map((x) => ({
    fullName: String(x.nameWithOwner),
    description: x.description || null,
    isPrivate: Boolean(x.isPrivate),
    language: x.primaryLanguage?.name ?? null,
    updatedAt: String(x.updatedAt ?? ''),
    url: String(x.url ?? ''),
  }));
}
