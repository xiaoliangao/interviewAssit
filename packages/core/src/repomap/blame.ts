import { run } from '../util/proc.js';

/**
 * 归因层：从 git log 算出「哪些文件是你动的、动了多少」。
 *
 * 这一层也不调模型。`git log --numstat` 就是答案本身。
 *
 * **全部是异步的**，理由和 `util/proc.ts` 里写的是同一条（code-review R10）：
 * 这些函数会在 Electron 主进程里被调用，而读一个几年历史的仓库的 `git log`
 * 要好几秒。同步跑法期间窗口整个不响应 —— 包括面试录音那条走 IPC 的分片落盘。
 * 原来这里是 `execFileSync`，那次审查只修到 clone/gh/archive，漏了归因本身，
 * 而归因恰恰是最慢的那个。
 *
 * 一个贯穿全项目的约束在这里第一次落地：**行数不等于贡献。**
 * `loc` 和 `share` 只用来给候选排序，绝不用来自动判定 responsibility_level。
 * 一个 20 行的并发 bug 修复可能比 2000 行模板代码重要得多，而 git 看不出这个差别。
 */

export interface CommitTouch {
  sha: string;
  authorEmail: string;
  authorName: string;
  date: string;
  subject: string;
  files: { path: string; added: number; deleted: number }[];
}

export interface BlameOptions {
  /** 你的 author 身份（邮箱或姓名片段），大小写不敏感，子串匹配 */
  authors: string[];
  since?: string;
  /** 安全阀：超过这个数就只取最近的 N 个提交 */
  maxCommits?: number;
  signal?: AbortSignal;
}

const GIT_MAX_BYTES = 256 * 1024 * 1024;

interface GitOut {
  text: string;
  truncated: boolean;
}

async function git(cwd: string, args: string[], signal?: AbortSignal): Promise<GitOut> {
  const r = await run('git', args, { cwd, signal, maxBytes: GIT_MAX_BYTES });
  if (!r.ok) {
    throw new Error(r.aborted ? '已取消' : r.stderr.trim().slice(0, 300) || `git 退出码 ${r.code}`);
  }
  return { text: r.stdout, truncated: r.truncated };
}

export async function isGitRepo(dir: string): Promise<boolean> {
  try {
    await git(dir, ['rev-parse', '--git-dir']);
    return true;
  } catch {
    return false;
  }
}

export async function headSha(dir: string): Promise<string | null> {
  try {
    return (await git(dir, ['rev-parse', 'HEAD'])).text.trim();
  } catch {
    return null;
  }
}

/** 仓库里出现过的 author，用来提示你该往 repos.yaml 的 authors 里填什么。 */
export async function listAuthors(dir: string, since?: string): Promise<{ identity: string; commits: number }[]> {
  const args = ['log', '--pretty=format:%ae\t%an'];
  if (since) args.push(`--since=${since}`);
  const counts = new Map<string, number>();
  for (const line of (await git(dir, args)).text.split('\n')) {
    if (!line.trim()) continue;
    const [email, name] = line.split('\t');
    const key = `${name ?? ''} <${email ?? ''}>`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([identity, commits]) => ({ identity, commits }))
    .sort((a, b) => b.commits - a.commits);
}

const RECORD = '\x1e';
const FIELD = '\x1f';

/**
 * 重命名后的路径解析。`--numstat -M` 会输出两种形态：
 *   old/a.go => new/b.go
 *   src/{old => new}/a.go
 * 两种都只取「现在的」路径 —— 否则一次目录改名会让你的历史贡献全部对不上模块。
 */
export function resolveRenamedPath(raw: string): string {
  const brace = raw.match(/^(.*)\{(.*?) => (.*?)\}(.*)$/);
  if (brace) {
    const [, pre, , to, post] = brace;
    return `${pre ?? ''}${to ?? ''}${post ?? ''}`.replace(/\/{2,}/g, '/');
  }
  const arrow = raw.split(' => ');
  return (arrow.length === 2 ? arrow[1]! : raw).trim();
}

export async function readCommits(dir: string, opts: BlameOptions): Promise<CommitTouch[]> {
  const args = [
    'log',
    '--numstat',
    '-M',
    '--no-merges',
    `--pretty=format:${RECORD}%H${FIELD}%ae${FIELD}%an${FIELD}%aI${FIELD}%s`,
  ];
  if (opts.since) args.push(`--since=${opts.since}`);
  if (opts.maxCommits) args.push(`--max-count=${opts.maxCommits}`);

  let raw: string;
  try {
    const out = await git(dir, args, opts.signal);
    if (out.truncated) {
      // 悄悄用半部历史算归因，会得到一个没有任何异常迹象的错数字。
      // 宁可在这里停下来让人加 maxCommits，也不要产出一个不知道错在哪的占比。
      throw new Error(
        `git 历史超过 ${GIT_MAX_BYTES / 1024 / 1024}MB，读到一半就截断了。` +
          '用截断的历史算归因会得到一个偏小且看不出错的占比，所以这里直接停下。' +
          '给这个仓库设一个 maxCommits（或在 repos.yaml 里填 since）再试。',
      );
    }
    raw = out.text;
  } catch (e) {
    throw new Error(`读取 git 历史失败（${dir}）：${(e as Error).message.slice(0, 300)}`);
  }

  const commits: CommitTouch[] = [];
  for (const chunk of raw.split(RECORD)) {
    if (!chunk.trim()) continue;
    const nl = chunk.indexOf('\n');
    const header = nl === -1 ? chunk : chunk.slice(0, nl);
    const body = nl === -1 ? '' : chunk.slice(nl + 1);
    const [sha, authorEmail, authorName, date, subject] = header.split(FIELD);
    if (!sha) continue;
    const files: CommitTouch['files'] = [];
    for (const line of body.split('\n')) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const [a, d, p] = parts;
      // 二进制文件是 "-"，计 0 行但仍算一次触碰
      files.push({
        path: resolveRenamedPath(p ?? ''),
        added: a === '-' ? 0 : Number(a) || 0,
        deleted: d === '-' ? 0 : Number(d) || 0,
      });
    }
    commits.push({
      sha,
      authorEmail: authorEmail ?? '',
      authorName: authorName ?? '',
      date: date ?? '',
      subject: subject ?? '',
      files,
    });
  }
  return commits;
}

export function isMine(c: CommitTouch, authors: string[]): boolean {
  if (authors.length === 0) return false;
  const hay = `${c.authorEmail} ${c.authorName}`.toLowerCase();
  return authors.some((a) => a.trim() !== '' && hay.includes(a.trim().toLowerCase()));
}

export interface FileAttribution {
  path: string;
  myAdded: number;
  myDeleted: number;
  myCommits: number;
  totalAdded: number;
  totalDeleted: number;
  totalCommits: number;
}

export interface Attribution {
  byFile: Map<string, FileAttribution>;
  myCommits: CommitTouch[];
  totalCommits: number;
  matchedAuthors: string[];
  /** 仓库里最活跃的几个身份，authors 填错时用来提示 */
  topAuthors: { identity: string; commits: number }[];
}

export function attribute(commits: CommitTouch[], authors: string[]): Attribution {
  const byFile = new Map<string, FileAttribution>();
  const mine: CommitTouch[] = [];
  const matched = new Set<string>();
  const authorCounts = new Map<string, number>();

  for (const c of commits) {
    const key = `${c.authorName} <${c.authorEmail}>`;
    authorCounts.set(key, (authorCounts.get(key) ?? 0) + 1);
    const ours = isMine(c, authors);
    if (ours) {
      mine.push(c);
      matched.add(key);
    }
    for (const f of c.files) {
      const cur =
        byFile.get(f.path) ??
        {
          path: f.path,
          myAdded: 0, myDeleted: 0, myCommits: 0,
          totalAdded: 0, totalDeleted: 0, totalCommits: 0,
        };
      cur.totalAdded += f.added;
      cur.totalDeleted += f.deleted;
      cur.totalCommits += 1;
      if (ours) {
        cur.myAdded += f.added;
        cur.myDeleted += f.deleted;
        cur.myCommits += 1;
      }
      byFile.set(f.path, cur);
    }
  }

  return {
    byFile,
    myCommits: mine,
    totalCommits: commits.length,
    matchedAuthors: [...matched],
    topAuthors: [...authorCounts.entries()]
      .map(([identity, c]) => ({ identity, commits: c }))
      .sort((a, b) => b.commits - a.commits)
      .slice(0, 8),
  };
}
