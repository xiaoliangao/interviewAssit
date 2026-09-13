import fs from 'node:fs';
import path from 'node:path';

/**
 * 原子地替换一个文件。
 *
 * `fs.writeFileSync(target, content)` 是**就地覆盖**：它先截断再写，
 * 中间挂掉就留下一个半截文件。而这里存的是事实库 —— 一个被截断的
 * `claims/xxx.json` 意味着那条主张连同它的边界和证据一起没了。
 *
 * 正确的做法只有一条路：同目录临时文件 → fsync → rename → fsync 目录。
 *   - **同目录**：跨文件系统 rename 不是原子的（会退化成拷贝+删除）。
 *   - **先 fsync 文件**：不然 rename 之后断电，你会得到一个长度对、
 *     内容是零的文件。
 *   - **再 fsync 目录**：rename 本身也要落盘，否则重启后目录项还是旧的。
 */

export function sha256File(file: string): string | null {
  try {
    // 延迟 require：这个模块被主进程和 CLI 都用，别把 crypto 拉进冷路径
    const { createHash } = require('node:crypto') as typeof import('node:crypto');
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

/** 把内容写进同目录的一个临时文件，fsync 之后返回它的路径。**还没有人看得见它。** */
export function stageFile(target: string, content: string): string {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const staged = path.join(dir, `.${path.basename(target)}.staged-${process.pid}-${Date.now()}`);
  const fd = fs.openSync(staged, 'w');
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return staged;
}

/** 把暂存文件发布到目标位置。rename 是原子的，目录也要 fsync。 */
export function publishStaged(staged: string, target: string): void {
  fs.renameSync(staged, target);
  fsyncDir(path.dirname(target));
}

/** 一步到位的原子写。没有「准备/提交」两阶段需求时用它。 */
export function writeFileAtomic(target: string, content: string): void {
  publishStaged(stageFile(target, content), target);
}

export function fsyncDir(dir: string): void {
  // Windows 上打开目录会失败，而那里 rename 的语义本来就不同 ——
  // 拿不到就算了，不要因为 fsync 目录失败让一次成功的写变成报错
  let fd: number | null = null;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    /* 见上 */
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* 同上 */
      }
    }
  }
}
