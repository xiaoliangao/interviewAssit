import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { RepoEntry as RepoEntrySchema, type RepoEntry } from '@assit/contract';
import { attribute, isGitRepo, headSha, listAuthors, readCommits } from '../repomap/blame.js';
import { gitAuthEnv } from './github.js';
import { ensureDir, paths } from '../util/paths.js';
import { has, run } from '../util/proc.js';
import { importArchive } from './archive.js';
import { loadReposOnly } from './validate.js';

/**
 * 接入自己的代码仓库（DESIGN §5.5）。
 *
 * 在这之前，「把仓库接进来」这件事只能手写 `data/facts/repos.yaml` ——
 * 桌面端里根本没有入口，而打包后的应用连命令行都没有。
 * 结果是项目解析、候选主张、代码证据整条链路在界面上**无从开始**。
 *
 * 三件事在这一层定死：
 *
 * 1. **仍然不做 GitHub OAuth。** 拉私有仓库靠你本机已有的凭据
 *    （`gh` 或 git 的 credential helper），我们不碰、不存、也不转发 token。
 *    带凭据的 URL 直接拒绝 —— repos.yaml 是明文文件，往里写 token
 *    等于把凭据落盘，而这个项目的规矩是凭据只进系统钥匙串。
 * 2. **默认 visibility 是 `private`。** 这个字段决定代码能不能发给云端模型，
 *    是硬约束不是标签。默认选宽松的那一档，意味着某天有人漏改一次就把
 *    公司代码发出去了 —— 默认必须是安全的那一侧，由人显式放宽。
 * 3. **克隆落在 `data/repos/`，不在 `data/facts/` 里。** facts/ 是不可重建的
 *    私人数据，建议单独做成私有 git 仓库；克隆随时能重新拉。
 */

export interface RepoRef {
  /** `org/name` */
  fullName: string;
  /** 能交给 git clone 的地址。本地目录时为 null */
  cloneUrl: string | null;
  host: string;
}

export class BadRepoRef extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'BadRepoRef';
  }
}

const NAME = '[A-Za-z0-9._-]+';

/**
 * 认下面这几种写法，因为人手边有的就是这几种：
 *
 *   https://github.com/org/name          （浏览器地址栏）
 *   https://github.com/org/name.git      （克隆对话框）
 *   git@github.com:org/name.git          （SSH）
 *   github.com/org/name                  （Go 的习惯写法）
 *   org/name                             （gh CLI 的写法）
 */
export function parseRepoRef(input: string): RepoRef {
  const raw = input.trim();
  if (!raw) throw new BadRepoRef('地址是空的');

  if (/^[a-z][a-z0-9+.-]*:\/\/[^/]*[:@]/i.test(raw) && /\/\/[^/@]*:[^/@]*@/.test(raw)) {
    throw new BadRepoRef(
      '这个地址里带着用户名或 token。\n' +
        '  它会被原样写进 data/facts/repos.yaml —— 一个明文文件。\n' +
        '  去掉凭据再贴一次：私有仓库用你本机已经登录的 `gh`，或者 git 的 credential helper。',
    );
  }

  let m = new RegExp(`^git@([^:]+):(${NAME})/(${NAME}?)(?:\\.git)?/?$`).exec(raw);
  if (m) return { host: m[1]!, fullName: `${m[2]}/${strip(m[3]!)}`, cloneUrl: raw };

  m = new RegExp(`^(?:https?://)?(?:www\\.)?([a-z0-9.-]+\\.[a-z]{2,})/(${NAME})/(${NAME}?)(?:\\.git)?/?$`, 'i').exec(raw);
  if (m) {
    const host = m[1]!.toLowerCase();
    const full = `${m[2]}/${strip(m[3]!)}`;
    return { host, fullName: full, cloneUrl: `https://${host}/${full}.git` };
  }

  m = new RegExp(`^(${NAME})/(${NAME})$`).exec(raw);
  if (m) {
    const full = `${m[1]}/${strip(m[2]!)}`;
    return { host: 'github.com', fullName: full, cloneUrl: `https://github.com/${full}.git` };
  }

  throw new BadRepoRef(
    `看不懂这个仓库地址：${raw}\n` +
      '  支持 https://github.com/org/name、git@github.com:org/name.git、org/name，' +
      '或者直接选一个本地目录。',
  );
}

function strip(name: string): string {
  return name.replace(/\.git$/i, '');
}

// ── 写 repos.yaml ─────────────────────────────────────────────────────────

/**
 * 用 `parseDocument` 改而不是整份重写：模板里每一段上面都写着为什么要填
 * authors、为什么 visibility 是硬约束。表单存一次就把注释全抹掉，
 * 等于把一份会自解释的配置退化成一堆裸字段。
 */
function writeRepos(entries: RepoEntry[]): void {
  const file = paths.reposFile;
  ensureDir(path.dirname(file));
  const plain = entries.map((e) => {
    const o: Record<string, unknown> = {
      full_name: e.full_name,
      local_path: e.local_path,
      visibility: e.visibility,
      authors: e.authors,
    };
    if (e.source && e.source !== 'git') o.source = e.source;
    if (e.since) o.since = e.since;
    if (e.exclude?.length) o.exclude = e.exclude;
    return o;
  });
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, YAML.stringify({ repos: plain }, { lineWidth: 0 }), 'utf8');
    return;
  }
  const doc = YAML.parseDocument(fs.readFileSync(file, 'utf8'));
  doc.set('repos', doc.createNode(plain));
  fs.writeFileSync(file, YAML.stringify(doc, { lineWidth: 0 }), 'utf8');
}

export interface AddRepoInput {
  localPath: string;
  fullName?: string;
  visibility?: 'public' | 'private' | 'nda';
  authors?: string[];
  since?: string;
  /** 上传的压缩包：没有 git，也就没有归因 */
  source?: 'git' | 'archive';
}

/**
 * 把一个**本地目录**登记进 repos.yaml。
 *
 * authors 不填时不去猜：留空写进去，界面会立刻显示「匹配到 0 个提交」。
 * 猜错一个身份比空着更糟 —— 空着你会去填，猜错了你会以为已经配好了，
 * 然后对着一份空的归因结果纳闷为什么没有候选主张。
 */
export async function addLocalRepo(input: AddRepoInput): Promise<RepoEntry> {
  const local = path.resolve(input.localPath.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
  if (!fs.existsSync(local)) throw new BadRepoRef(`目录不存在：${local}`);
  if (!fs.statSync(local).isDirectory()) throw new BadRepoRef(`不是目录：${local}`);
  const source = input.source ?? 'git';
  if (source === 'git' && !(await isGitRepo(local))) {
    throw new BadRepoRef(
      `${local} 不是一个 git 仓库。\n` +
        '  归因层靠 `git log` 算「哪些代码是你写的」，没有 .git 就没有归因。\n' +
        '  如果这份代码确实没有版本历史，用「上传压缩包」那条路 —— ' +
        '它会明确标成不可归因，而不是假装能算。',
    );
  }

  const full = input.fullName?.trim() || inferFullName(local);
  const entry: RepoEntry = {
    full_name: full,
    local_path: local,
    visibility: input.visibility ?? 'private',
    authors: input.authors ?? [],
    source,
    ...(input.since ? { since: input.since } : {}),
    exclude: [],
  };

  const cur = loadReposOnly().repos;
  const i = cur.findIndex((r) => r.full_name === full || path.resolve(r.local_path) === local);
  if (i >= 0) cur[i] = { ...cur[i]!, ...entry };
  else cur.push(entry);
  writeRepos(cur);
  return entry;
}

/** 从 remote 或目录名推 `org/name`。推不出就用目录名，不编。 */
function inferFullName(dir: string): string {
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return parseRepoRef(url).fullName;
  } catch {
    return path.basename(dir);
  }
}

export function removeRepo(fullName: string): boolean {
  const cur = loadReposOnly().repos;
  const next = cur.filter((r) => r.full_name !== fullName);
  if (next.length === cur.length) return false;
  writeRepos(next);
  return true;
}

export function updateRepo(fullName: string, patch: Partial<RepoEntry>): RepoEntry {
  const cur = loadReposOnly().repos;
  const i = cur.findIndex((r) => r.full_name === fullName);
  if (i < 0) throw new BadRepoRef(`repos.yaml 里没有 ${fullName}`);
  const merged = { ...cur[i]!, ...patch };
  const parsed = RepoEntrySchema.safeParse(merged);
  if (!parsed.success) {
    throw new BadRepoRef(
      parsed.error.issues.map((x: { path: (string | number)[]; message: string }) => `${x.path.join('.')}: ${x.message}`).join('；'),
    );
  }
  cur[i] = parsed.data;
  writeRepos(cur);
  return parsed.data;
}

// ── 克隆 ──────────────────────────────────────────────────────────────────

export interface CloneResult {
  entry: RepoEntry;
  localPath: string;
  /** 用的是 gh 还是 git —— 私有仓库失败时这条决定了该让人去做什么 */
  via: 'gh' | 'git';
  alreadyThere: boolean;
}

/**
 * 克隆一个远端仓库并登记。
 *
 * 优先用 `gh repo clone`：私有仓库要凭据，而 `gh` 那边多半已经登录过了 ——
 * 让人再配一遍 token 是最容易让人放弃的一步。没有 gh 就回退到 `git clone`，
 * 由 git 自己的 credential helper 处理。
 *
 * **完整克隆，不做 shallow。** 归因靠 `git log --numstat` 走全部历史，
 * `--depth 1` 会让「我在这个仓库里做过什么」变成「我最后一次提交做了什么」。
 */
export async function cloneRepo(
  ref: string,
  opts: {
    visibility?: 'public' | 'private' | 'nda';
    authors?: string[];
    timeoutMs?: number;
    /** 取消。克隆一个大仓库要几分钟，中途改主意是常态 */
    signal?: AbortSignal;
  } = {},
): Promise<CloneResult> {
  const r = parseRepoRef(ref);
  if (!r.cloneUrl) throw new BadRepoRef('这是一个本地路径，直接登记就行，不用克隆');

  const dest = path.join(paths.clonesDir, r.fullName.replace('/', path.sep));
  const already = fs.existsSync(dest) && (await isGitRepo(dest));
  // gh 优先：那一档凭据留在 gh 那边，我们一行都不经手。
  // 没有 gh 就用 git，并且在有 PAT 时把它通过环境变量交给 git（见 gitAuthEnv）。
  const auth = r.host === 'github.com' ? gitAuthEnv() : null;
  const via: 'gh' | 'git' = r.host === 'github.com' && (await has('gh')) ? 'gh' : 'git';

  if (!already) {
    if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
      throw new BadRepoRef(`${dest} 已经存在而且不是 git 仓库。先手动清掉它。`);
    }
    ensureDir(path.dirname(dest));
    const [cmd, args] =
      via === 'gh'
        ? ['gh', ['repo', 'clone', r.fullName, dest]]
        : ['git', ['clone', r.cloneUrl, dest]];
    const out = await run(cmd as string, args as string[], {
      timeoutMs: opts.timeoutMs ?? 10 * 60 * 1000,
      signal: opts.signal,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_ASKPASS: 'echo',
        // token 走环境变量，**不进 argv 也不进 URL**：
        // 进 URL 会被 git clone 写进 .git/config 永久留在磁盘上，
        // 进 argv 则同机任何进程 ps 一下就能看到。
        ...(via === 'git' && auth ? auth : {}),
      },
    });
    if (out.aborted) {
      fs.rmSync(dest, { recursive: true, force: true }); // 取消要清掉自己写了一半的东西
      throw new BadRepoRef('克隆已取消。');
    }
    if (!out.ok) {
      // 交互式提示被关掉了（GIT_TERMINAL_PROMPT=0），所以私有仓库缺凭据时
      // 是立即失败而不是卡住等输入 —— 在桌面端里那等于整个界面无响应。
      const err = scrub(`${out.stderr ?? ''}${out.stdout ?? ''}`).trim();
      throw new BadRepoRef(
        `克隆失败（${via}）：${err || '未知错误'}\n` +
          (via === 'gh'
            ? '  如果是私有仓库，先确认 `gh auth status` 是登录状态。'
            : auth
              ? '  钥匙串里那个 token 对这个仓库可能没有权限。细粒度 PAT 要在\n' +
                '  「Repository access」里把这个仓库勾上，权限给到 Contents: Read-only。'
              : '  私有仓库需要凭据。三条路任选：装 `gh` 并 `gh auth login`\n' +
                '  （最好，凭据留在 gh 那边我们不经手）；在设置里粘一个细粒度 PAT；\n' +
                '  或者这个仓库本来就是公开的话，确认地址没打错。'),
      );
    }
  }

  const entry = await addLocalRepo({
    localPath: dest,
    fullName: r.fullName,
    visibility: opts.visibility ?? 'private',
    authors: opts.authors,
  });
  return { entry, localPath: dest, via, alreadyThere: already };
}

/** git 的报错里可能带着 URL 上的凭据。往界面和日志里送之前先抹掉。 */
function scrub(s: string): string {
  return s.replace(/\/\/[^/@\s]+:[^/@\s]+@/g, '//«已隐去»@');
}

// ── 状态 ──────────────────────────────────────────────────────────────────

export interface RepoStatus {
  full_name: string;
  local_path: string;
  visibility: 'public' | 'private' | 'nda';
  /** git（能归因）还是 archive（上传的压缩包，只能出结构） */
  source: 'git' | 'archive';
  authors: string[];
  since: string | null;
  exists: boolean;
  isGit: boolean;
  head: string | null;
  /** 仓库里最活跃的几个 git 身份，用来提示 authors 该填什么 */
  identities: { identity: string; commits: number }[];
  /** 按当前 authors 命中多少提交。**0 是最重要的一个信号** */
  myCommits: number;
  totalCommits: number;
}

/**
 * 每个仓库的接入状态。
 *
 * `myCommits` 是这一屏存在的理由：authors 填错的后果是归因结果为空 ——
 * 扫描「成功」、没有任何报错、就是一条候选主张都出不来。
 * 把「按你填的身份匹配到 0 个提交」摆在脸上，这个坑才填得上。
 */
export async function repoStatuses(opts: { maxCommits?: number } = {}): Promise<RepoStatus[]> {
  return Promise.all(loadReposOnly().repos.map(async (r) => {
    const exists = fs.existsSync(r.local_path);
    const git = exists && (await isGitRepo(r.local_path));
    let identities: { identity: string; commits: number }[] = [];
    let myCommits = 0;
    let totalCommits = 0;
    if (git) {
      try {
        identities = (await listAuthors(r.local_path, r.since)).slice(0, 8);
        const commits = await readCommits(r.local_path, {
          authors: r.authors,
          since: r.since,
          maxCommits: opts.maxCommits ?? 4000,
        });
        const a = attribute(commits, r.authors);
        myCommits = a.myCommits.length;
        totalCommits = a.totalCommits;
      } catch {
        /* 仓库损坏或历史为空时不让整屏打不开 */
      }
    }
    return {
      full_name: r.full_name,
      local_path: r.local_path,
      visibility: r.visibility,
      source: r.source ?? 'git',
      authors: r.authors,
      since: r.since ?? null,
      exists,
      isGit: git,
      head: git ? await headSha(r.local_path) : null,
      identities,
      myCommits,
      totalCommits,
    };
  }));
}

// ── 压缩包 ────────────────────────────────────────────────────────────────

/**
 * 导入一个压缩包并登记成仓库。
 *
 * **`authors` 永远是空的，而且不该填** —— 压缩包没有提交历史，
 * 归因这件事从源头上就不成立。界面要把「不可归因」写出来，
 * 而不是显示一个永远是 0 的匹配数让人以为是自己填错了。
 */
export async function importArchiveRepo(
  zipPath: string,
  opts: { name?: string; visibility?: 'public' | 'private' | 'nda'; signal?: AbortSignal } = {},
): Promise<{ entry: RepoEntry; files: number; bytes: number }> {
  const r = await importArchive(zipPath, { name: opts.name, signal: opts.signal });
  const entry = await addLocalRepo({
    localPath: r.localPath,
    fullName: r.name,
    visibility: opts.visibility ?? 'private',
    source: 'archive',
  });
  return { entry, files: r.files, bytes: r.bytes };
}
