import fs from 'node:fs';
import type { Db } from '../db/index.js';
import { publishOp } from '../db/file-ops.js';
import { sha256File, stageFile } from '../util/atomic.js';
import { newId, sha256 } from '../util/hash.js';

/**
 * 一次写好几个文件 + 一组库改动，走 `db/file-ops.ts` 的 prepared → committed → published。
 *
 * 知识库的一次整理要写好几页、重算 index.md、追加 log.md，同时改索引表、把提案标成已写。
 * 文件写不进 SQLite 的事务 —— 把 writeFileSync 塞进事务回调里只是「在同一个回调里」，
 * 不是「在同一个事务里」（code-review R08）。所以照事实库那套来：
 *
 *   ① 准备：每个文件的新内容先写进同目录的暂存文件并 fsync，还没有人看得见
 *   ② 提交：一个事务里写库改动 + 每个文件一行 prepared。唯一的提交决议在这一刻产生
 *   ③ 发布：逐个 rename、标记完成。中途崩了，`openDb()` 启动时的恢复按 hash 补完
 *
 * 提交之前任何一步失败：暂存文件全删，当没发生过。
 */
export interface FileWrite {
  /** 绝对路径 */
  file: string;
  content: string;
  /** 记进 file_ops.note，出了冲突时给人看是哪一次写 */
  note: string;
}

export class NestedKbWrite extends Error {
  constructor() {
    super('知识库的写入不能放在别的事务里：文件写不进数据库事务，外层回滚只会回滚一半');
    this.name = 'NestedKbWrite';
  }
}

export function commitFiles(db: Db, writes: FileWrite[], dbWork: () => void): void {
  if (db.inTransaction) throw new NestedKbWrite();
  const staged: { opId: string; file: string; staged: string; before: string | null; after: string; note: string }[] = [];
  try {
    for (const w of writes) {
      staged.push({
        opId: newId('op-'),
        file: w.file,
        staged: stageFile(w.file, w.content),
        before: sha256File(w.file),
        after: sha256(w.content),
        note: w.note,
      });
    }
    db.transaction(() => {
      dbWork();
      const ins = db.prepare(
        `INSERT INTO file_ops (op_id, file, before_sha, after_sha, staged_path, note) VALUES (?,?,?,?,?,?)`,
      );
      for (const s of staged) ins.run(s.opId, s.file, s.before, s.after, s.staged, s.note);
    })();
  } catch (e) {
    for (const s of staged) fs.rmSync(s.staged, { force: true });
    throw e;
  }
  // 提交已经产生了：这一步失败也不回滚，启动时的恢复会补完
  for (const s of staged) publishOp(db, s.opId, s.staged, s.file);
}
