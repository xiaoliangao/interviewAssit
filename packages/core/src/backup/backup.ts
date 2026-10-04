import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDb, type Db } from '../db/index.js';
import { writeFileAtomic } from '../util/atomic.js';
import { ensureDir, paths } from '../util/paths.js';
import { BACKUP_FORMAT, BadBackup, parseManifest, type BackupCounts, type BackupManifest } from './manifest.js';

/**
 * 一致性备份与恢复（plan S0.1）。
 *
 * ## 为什么不是「把 data/ 拷走」
 *
 * 因为 SQLite 开着 WAL：`assit.sqlite` 这一个文件不是完整状态，
 * 刚写进去的东西还在 `-wal` 里。拷贝三个文件也不行 —— 拷的中途有人写入，
 * 你会得到一个页面来自不同时刻的库。SQLite 自己提供了在线备份 API
 * （<https://www.sqlite.org/backup.html>），源库被写入时它会自动重来，
 * 所以这里走 `db.backup()`，不碰文件。
 *
 * ## 先快照库，再拷文件
 *
 * 两者之间总会有一个时间差，问题是差在哪一侧。事实文件是真源、
 * 库是索引（DESIGN §11.4），所以要让「文件比库新」而不是反过来：
 * 前者 `syncFacts` 一跑就收敛，后者意味着库里有一条文件佐证不了的记录。
 *
 * ## 不进备份的东西
 *
 *   - `repos/`：克隆，几个 GB，随时能从远端再拉。
 *   - `out/`：生成的 PDF、地图，都能重新生成。
 *   - `recordings/`：面试录音默认 30 天自动删。把它放进备份等于
 *     悄悄废掉那条保留策略 —— 你在第 30 天删掉了音频，而第 5 天的备份里
 *     还留着对方的声音，永远。要留就得是明确的选择，所以走 `withAudio`。
 */

/** 备份会拿走的目录，相对数据根。顺序即拷贝顺序。 */
// kb/ 是 App 内维护的知识库（2026-10-04）：原件和整理过的页面都是你的，丢了不能重采
const ROOTS = ['facts', 'artifacts', 'config', 'kb'] as const;
const AUDIO_ROOT = 'recordings';

export interface BackupResult {
  dest: string;
  manifest: BackupManifest;
  fileCount: number;
  bytes: number;
}

export interface BackupOptions {
  /**
   * 已经开着的库。传进来就用它做在线备份，不另开一条连接。
   *
   * 调用方手里本来就有一个句柄，而多开一次 `openDb` 会顺带跑一遍
   * 未完成文件写入的恢复 —— 「备份」这个动作不该改动源数据。
   */
  db?: Db;
  /** 一并备份面试录音。默认不带 —— 见模块头 */
  withAudio?: boolean;
  signal?: AbortSignal;
}

function sha256Of(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** 递归列出一个目录下的所有普通文件，返回相对 `root` 的路径。 */
function walk(root: string, rel = ''): string[] {
  const abs = path.join(root, rel);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const r = rel ? path.join(rel, e.name) : e.name;
    // 软链不跟进去：一个指向 / 的软链会让备份变成整块磁盘，
    // 而指向外部的软链在恢复到另一台机器之后本来也是断的
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) out.push(...walk(root, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

function countsOf(db: Db): BackupCounts {
  const n = (t: string): number => {
    try {
      return (db.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as { c: number }).c;
    } catch {
      return 0;
    }
  };
  return {
    claims: n('claims'),
    applications: n('applications'),
    questions: n('questions'),
    reviews: n('reviews'),
    sessions: n('interview_sessions'),
    artifacts: n('artifacts'),
    jobs: n('jobs'),
  };
}

function schemaHeadOf(db: Db): string | null {
  try {
    const r = db
      .prepare('SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1')
      .get() as { name: string } | undefined;
    return r?.name ?? null;
  } catch {
    return null;
  }
}

/** 备份目录不能落在数据目录里面，否则备份会把自己越拷越大。 */
function assertOutside(dest: string, data: string): void {
  const d = path.resolve(dest);
  const root = path.resolve(data);
  if (d === root || d.startsWith(root + path.sep)) {
    throw new BadBackup(`备份目录不能放在数据目录里面：${d}\n  它会把自己也拷进去。换一个外面的位置。`);
  }
}

export async function createBackup(dest: string, opts: BackupOptions = {}): Promise<BackupResult> {
  const data = paths.data;
  assertOutside(dest, data);
  if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
    throw new BadBackup(`${dest} 不是空目录。备份不覆盖已有内容，换一个路径。`);
  }
  ensureDir(dest);

  const files: Record<string, string> = {};
  let totalBytes = 0;
  const record = (relPath: string, absPath: string): void => {
    files[relPath] = sha256Of(absPath);
    totalBytes += fs.statSync(absPath).size;
  };

  // 1. 先快照库。在线备份 API 自己保证一致性，源库此刻可以照常读写。
  const dbDest = path.join(dest, 'assit.sqlite');
  const src = opts.db ?? openDb();
  try {
    await src.backup(dbDest);
  } finally {
    if (!opts.db) src.close();
  }
  opts.signal?.throwIfAborted();

  // 2. 再拷文件。这个顺序让「文件比库新」，而那一侧 syncFacts 能收敛。
  const roots = opts.withAudio ? [...ROOTS, AUDIO_ROOT] : [...ROOTS];
  for (const r of roots) {
    const from = path.join(data, r);
    if (!fs.existsSync(from)) continue;
    for (const rel of walk(from)) {
      opts.signal?.throwIfAborted();
      const srcFile = path.join(from, rel);
      const dstFile = path.join(dest, r, rel);
      ensureDir(path.dirname(dstFile));
      fs.copyFileSync(srcFile, dstFile);
      record(path.posix.join(r, rel.split(path.sep).join('/')), dstFile);
    }
  }

  // 3. 计数从快照里读，不从源库读 —— 清单描述的是备份，不是此刻的现场。
  //    读完把快照切回单文件模式（journal_mode=DELETE）：备份里留着 -wal/-shm
  //    既会让 sha256 对不上，也让人没法把这个库单独拷走看一眼。
  const snap = new Database(dbDest);
  let counts: BackupCounts;
  let schemaHead: string | null;
  try {
    counts = countsOf(snap as unknown as Db);
    schemaHead = schemaHeadOf(snap as unknown as Db);
    snap.pragma('journal_mode = DELETE');
  } finally {
    snap.close();
  }
  for (const sfx of ['-wal', '-shm']) fs.rmSync(dbDest + sfx, { force: true });
  record('assit.sqlite', dbDest);

  const excluded: BackupManifest['excluded'] = [
    { what: 'repos/', why: '克隆的仓库，从远端能再拉一份' },
    { what: 'out/', why: '生成的 PDF 与地图，能重新生成' },
    { what: '系统钥匙串里的凭据', why: '凭据不跟着备份走。恢复之后要重新填 API key 和 GitHub token' },
  ];
  if (!opts.withAudio) {
    excluded.push({
      what: 'recordings/',
      why: '面试录音默认 30 天自动删。放进备份会让那条保留策略形同虚设；要带上用 --with-audio',
    });
  }

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    createdAt: new Date().toISOString(),
    sourceDataDir: path.resolve(data),
    schemaHead,
    counts,
    files,
    totalBytes,
    excluded,
  };
  writeFileAtomic(path.join(dest, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return { dest, manifest, fileCount: Object.keys(files).length, bytes: totalBytes };
}

export interface VerifyResult {
  /** 能不能恢复。只看少了什么和坏了什么 */
  ok: boolean;
  manifest: BackupManifest;
  /** 清单里有、备份里没有的 */
  missing: string[];
  /** 内容和清单对不上的 */
  corrupt: string[];
  /**
   * 备份里有、清单里没写的。报出来但不拦着恢复 ——
   * 一个 .DS_Store 或者有人打开看过一眼的痕迹，不该让一份好备份变得恢复不了。
   * 恢复本来也只拷清单里列着的文件。
   */
  extra: string[];
}

/**
 * 核对一份备份。恢复之前必跑。
 *
 * 拷到一半断掉的备份和完整的备份长得一样，区别只有逐个文件核 sha256
 * 才看得出来 —— 而这件事必须发生在动目标目录之前。
 */
export function verifyBackup(src: string): VerifyResult {
  const mf = path.join(src, 'manifest.json');
  if (!fs.existsSync(mf)) {
    throw new BadBackup(`${src} 里没有 manifest.json，它不是一份备份（或者没拷完）`);
  }
  const manifest = parseManifest(fs.readFileSync(mf, 'utf8'));

  const missing: string[] = [];
  const corrupt: string[] = [];
  for (const [rel, want] of Object.entries(manifest.files)) {
    const abs = path.join(src, rel);
    if (!fs.existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    if (sha256Of(abs) !== want) corrupt.push(rel);
  }

  const listed = new Set(Object.keys(manifest.files));
  const extra = walk(src)
    .map((p) => p.split(path.sep).join('/'))
    .filter((p) => p !== 'manifest.json' && !listed.has(p));

  return { ok: missing.length === 0 && corrupt.length === 0, manifest, missing, corrupt, extra };
}

export interface RestoreResult {
  dest: string;
  manifest: BackupManifest;
  fileCount: number;
  /** 原来的数据目录被挪到哪儿了。没挪就是 null */
  movedAside: string | null;
  /** 恢复时作废掉的授权，逐条说清 */
  invalidated: string[];
}

export interface RestoreOptions {
  /** 目标非空时先把它整个挪开再恢复。绝不删除 */
  force?: boolean;
}

/**
 * 把一份备份恢复到 `dest`。
 *
 * ## 恢复不是「把文件拷回去」就完了
 *
 * 备份带着数据，但带不走授权 —— 凭据在系统钥匙串里，而钥匙串不属于
 * 这份备份。恢复之后如果不做任何处理，你会得到一个看起来配好了模型、
 * 连着 GitHub、平台首轮也放行过的系统，而这三件事一件都不成立。
 *
 * 所以恢复的最后一步是把这些「未来的许可」全部作废，逐条报给人看：
 * 重新填一次 key 是几十秒的事，而一个以为自己有授权的采集器要贵得多。
 * 历史记录不动 —— 投递、面试、答题都是已经发生过的事实，不是许可。
 */
export function restoreBackup(src: string, dest: string, opts: RestoreOptions = {}): RestoreResult {
  const v = verifyBackup(src);
  if (!v.ok) {
    const lines = [
      '这份备份核对不过，没有动目标目录：',
      v.missing.length ? `  少了 ${v.missing.length} 个文件：${v.missing.slice(0, 3).join('、')}` : '',
      v.corrupt.length ? `  对不上 ${v.corrupt.length} 个文件：${v.corrupt.slice(0, 3).join('、')}` : '',
    ].filter(Boolean);
    throw new BadBackup(lines.join('\n'));
  }

  const target = path.resolve(dest);
  assertOutside(src, target);

  let movedAside: string | null = null;
  if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
    if (!opts.force) {
      throw new BadBackup(
        `${target} 不是空目录。\n` +
          '  恢复会覆盖它。确认之后加 --force：原目录会被整个挪到旁边，不会删。',
      );
    }
    // 挪开，不删。恢复错了目录这件事必须可逆
    movedAside = `${target}.before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.renameSync(target, movedAside);
  }
  ensureDir(target);

  for (const rel of Object.keys(v.manifest.files)) {
    const to = path.join(target, rel);
    ensureDir(path.dirname(to));
    fs.copyFileSync(path.join(src, rel), to);
  }

  const invalidated = invalidateAuthorizations(
    path.join(target, 'assit.sqlite'),
    v.manifest.sourceDataDir,
    target,
  );

  // 改完路径再开一次库：openDb 会跑 recoverFileOps，把「已提交但没发布」的
  // 那次写入补完。这跟正常重启走的是同一条路 —— 提交的决议在库里已经产生了，
  // 恢复不该改变它的语义，只该把路径指对。
  const db = openDb(path.join(target, 'assit.sqlite'));
  const stuck = db.prepare("SELECT COUNT(*) c FROM file_ops WHERE status <> 'completed'").get() as { c: number };
  db.close();
  if (stuck.c > 0) invalidated.push(`${stuck.c} 个文件写入没能收敛，界面上会标出来等你确认`);

  return {
    dest: target,
    manifest: v.manifest,
    fileCount: Object.keys(v.manifest.files).length,
    movedAside,
    invalidated,
  };
}

/**
 * 恢复之后作废掉一切「未来的许可」。
 *
 * 判断标准只有一条：它是「已经发生过的事」还是「接下来可以做的事」。
 * 前者是历史，原样保留；后者跟着这台机器和这个钥匙串，不跟着数据走。
 *
 * 这里刻意用裸连接而不是 `openDb`：openDb 一打开就会跑 recoverFileOps，
 * 而那时 `staged_path` 还是源机器上的绝对路径 —— 要么补不完，
 * 要么撞上一个碰巧存在的同名路径，从不相干的位置发布出去。
 * 先在这里把路径改对，再由调用方开库让恢复照常进行。
 */
function invalidateAuthorizations(dbFile: string, sourceRoot: string, targetRoot: string): string[] {
  const out: string[] = [];
  const db = new Database(dbFile) as unknown as Db;
  try {
    // 模型接入点：key 在钥匙串里，没跟过来。不清掉 is_available 的话，
    // 路由会挑中一个其实没有 key 的接入点，然后在最需要它的时候报 401
    const p = db.prepare('UPDATE model_providers SET is_available = 0 WHERE is_available = 1').run();
    if (p.changes > 0) out.push(`${p.changes} 个模型接入点标为不可用（API key 在钥匙串里，没跟着备份走）`);

    // 平台首轮放行：换了机器就该重来一次，revokeFirstRun 的注释里写的就是这个场景
    const f = db
      .prepare('UPDATE platform_safety_state SET first_run_cleared_at = NULL, first_run_cleared_note = NULL WHERE first_run_cleared_at IS NOT NULL')
      .run();
    if (f.changes > 0) out.push(`${f.changes} 个平台退回首轮闸门（放行是给那台机器的，不是给这份数据的）`);

    // 风控锁只加不减：备份里没锁不代表这台机器没被盯上
    const locked = db.prepare("SELECT COUNT(*) c FROM platform_safety_state WHERE locked = 1").get() as { c: number };
    if (locked.c > 0) out.push(`${locked.c} 个平台的风控锁原样保留（恢复不解锁）`);

    // 未收敛的文件操作：把源机器的绝对路径改写到恢复后的位置。
    // 暂存文件就在 facts/ 里，跟着备份过来了，只是路径前缀不对。
    const rows = db
      .prepare("SELECT op_id, file, staged_path FROM file_ops WHERE status='prepared'")
      .all() as { op_id: string; file: string; staged_path: string }[];
    let moved = 0;
    let orphan = 0;
    const rebase = (p: string): string | null => {
      const abs = path.resolve(p);
      if (abs === sourceRoot) return targetRoot;
      if (!abs.startsWith(sourceRoot + path.sep)) return null;
      return path.join(targetRoot, path.relative(sourceRoot, abs));
    };
    for (const r of rows) {
      const staged = rebase(r.staged_path);
      const file = rebase(r.file);
      if (staged === null || file === null) {
        // 指向数据目录外面：这条没法自动补完，交给人
        db.prepare("UPDATE file_ops SET status='conflict', settled_at=datetime('now'), note=COALESCE(note,'')||' 恢复自备份：路径在数据目录之外' WHERE op_id=?")
          .run(r.op_id);
        orphan += 1;
        continue;
      }
      db.prepare('UPDATE file_ops SET staged_path=?, file=? WHERE op_id=?').run(staged, file, r.op_id);
      moved += 1;
    }
    if (moved > 0) out.push(`${moved} 个未完成的文件写入已改指到新位置，开库时会补完`);
    if (orphan > 0) out.push(`${orphan} 个未完成的文件写入指向数据目录之外，标为待人工确认`);

    // claims 的 source_path 同理：它存的是绝对路径，不改的话
    // setClaimField 会往源机器的位置写，而那里可能根本不存在
    const claims = db
      .prepare("UPDATE claims SET source_path = ? || substr(source_path, ?) WHERE source_path LIKE ? || '%'")
      .run(targetRoot, sourceRoot.length + 1, sourceRoot + path.sep);
    if (claims.changes > 0) out.push(`${claims.changes} 条主张的真源文件路径改指到新位置`);
  } finally {
    db.close();
  }
  return out;
}
