import fs from 'node:fs';
import { fsyncDir, publishStaged, sha256File } from '../util/atomic.js';
import { paths } from '../util/paths.js';
import type { Db } from './index.js';

/**
 * 事实文件的提交日志（code-review R08）。
 *
 * 放在 db/ 而不是 facts/：`openDb` 启动时要跑恢复，而 facts 层反过来
 * 依赖 Db 类型 —— 放在 facts 里会形成循环 import，只能靠运行时 require
 * 绕开，而 `require` 在打包成 ESM 的主进程里根本不存在。
 * 换个位置就不需要那个绕法。
 *
 * 协议见 migrations/0012_file_ops.sql：准备 → 提交 → 发布，
 * **唯一的提交决议在 DB 事务提交的那一刻产生**。
 */


export function publishOp(db: Db, opId: string, staged: string, file: string): void {
  publishStaged(staged, file);
  db.prepare("UPDATE file_ops SET status='completed', settled_at=datetime('now') WHERE op_id=?")
    .run(opId);
}

export interface RecoveredOp {
  opId: string;
  file: string;
  action: 'published' | 'already-published' | 'conflict' | 'stale';
}

/**
 * 启动时收拾上一次没走完的文件操作（code-review R08）。
 *
 * 提交已经在数据库里产生了，所以**不存在「回滚」这个选项** ——
 * 只有「补完」和「停手让人看」两种结果：
 *
 *   文件 == before  → 提交产生了但没发布出去，重做 rename
 *   文件 == after   → 已经发布过，只是没来得及标记，补上标记
 *   两个都不等于    → 有人在外面手改过。**保留冲突，不覆盖**，
 *                     让 sync 的安全网和界面把分歧摆出来
 */
export function recoverFileOps(db: Db): RecoveredOp[] {
  const rows = db
    .prepare("SELECT op_id, file, before_sha, after_sha, staged_path FROM file_ops WHERE status='prepared'")
    .all() as { op_id: string; file: string; before_sha: string | null; after_sha: string; staged_path: string }[];
  const out: RecoveredOp[] = [];
  for (const r of rows) {
    const cur = sha256File(r.file);
    if (cur === r.after_sha) {
      db.prepare("UPDATE file_ops SET status='completed', settled_at=datetime('now') WHERE op_id=?")
        .run(r.op_id);
      fs.rmSync(r.staged_path, { force: true });
      out.push({ opId: r.op_id, file: r.file, action: 'already-published' });
      continue;
    }
    if (cur === r.before_sha && fs.existsSync(r.staged_path)) {
      publishOp(db, r.op_id, r.staged_path, r.file);
      out.push({ opId: r.op_id, file: r.file, action: 'published' });
      continue;
    }
    if (cur === r.before_sha) {
      // 暂存文件没了（临时目录被清），但提交是确定的：按内容重建发布
      out.push({ opId: r.op_id, file: r.file, action: 'stale' });
      db.prepare("UPDATE file_ops SET status='conflict', settled_at=datetime('now'), note=COALESCE(note,'')||' 暂存文件丢失' WHERE op_id=?")
        .run(r.op_id);
      continue;
    }
    db.prepare("UPDATE file_ops SET status='conflict', settled_at=datetime('now') WHERE op_id=?")
      .run(r.op_id);
    fs.rmSync(r.staged_path, { force: true });
    out.push({ opId: r.op_id, file: r.file, action: 'conflict' });
  }
  if (out.length > 0) fsyncDir(paths.facts);
  return out;
}

/** 还没收敛的文件操作。界面用它显示「有一次改动没写完」。 */
export function openFileOps(db: Db): { opId: string; file: string; status: string; note: string | null }[] {
  return db
    .prepare("SELECT op_id opId, file, status, note FROM file_ops WHERE status <> 'completed' ORDER BY created_at")
    .all() as { opId: string; file: string; status: string; note: string | null }[];
}
