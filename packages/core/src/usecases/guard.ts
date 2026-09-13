import type { Db } from '../db/index.js';
import { guardStatus, type GuardStatus } from '../guard/access.js';

/**
 * 平台闸门的全景。
 *
 * 「有哪些平台」这个问题只有数据库知道 —— 它是访问记录和锁状态的并集，
 * 不是一张写死的枚举表（枚举表会漏掉你刚配的那个站）。
 * 这段 SQL 以前在 CLI 和 IPC 里各抄了一份，两份还不一样：
 * IPC 过滤掉了 `*`，CLI 没有。**这就是重复迟早会长歪的样子。**
 */

export interface PlatformGuard extends GuardStatus {
  platform: string;
}

export function board(db: Db, opts: { includeGlobal?: boolean } = {}): PlatformGuard[] {
  const platforms = (
    db
      .prepare(
        `SELECT DISTINCT platform FROM platform_access_events
         UNION SELECT platform FROM platform_safety_state`,
      )
      .all() as { platform: string }[]
  )
    .map((r) => r.platform)
    // `*` 是全局锁，不是一个平台。列在平台清单里会让人以为自己配了一个叫 * 的站
    .filter((p) => opts.includeGlobal || p !== '*')
    .sort();
  return platforms.map((p) => ({ ...guardStatus(db, p), platform: p }));
}
