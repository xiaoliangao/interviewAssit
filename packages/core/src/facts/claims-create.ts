import fs from 'node:fs';
import path from 'node:path';
import type { Claim } from '@assit/contract';
import type { Db } from '../db/index.js';
import { publishOp } from '../db/file-ops.js';
import { newId, sha256 } from '../util/hash.js';
import { stageFile } from '../util/atomic.js';
import { paths } from '../util/paths.js';
import { NestedTransactionNotAllowed } from './claims-write.js';
import { claimRow } from './sync.js';

/**
 * 新建经历要点：写真源文件、建索引行、记一条事件，同一个提交决议（code-review R08）。
 *
 * 2026-10-13 之前要点只有一个来源 —— `repomap:propose` 从代码仓库长出来。
 * 课程项目、比赛、拿不到公司代码的实习，在 App 里都没地方写；
 * 整条主线（简历、BOSS 文案、网申、备面资料）因此在真实库上一条要点都没有。
 *
 * 为什么不是「写文件，然后 sync」：sync 只建索引、不记事件。新建这一下要留痕
 * （谁、什么时候、从哪来的），而事件和文件必须同生共死 —— 和 `setClaimFields` 同一个协议：
 * 暂存 → 一个事务里写行、事件、prepared 记录 → 发布。新文件没有 before，
 * `before_sha` 记 null，恢复时「文件还不存在」就等于「还没发布」。
 */

export class ClaimIdTaken extends Error {
  constructor(id: string) {
    super(`无法保存：经历要点 ${id} 已存在。`);
    this.name = 'ClaimIdTaken';
  }
}

/**
 * 按前缀分配下一批编号：`claim-manual-001`、`claim-manual-002`…
 * 文件和库都要看 —— 文件里删掉的要点库里还留着（标成不采用），编号不能重用，
 * 否则一份旧简历引用的 claim id 会指到一条新内容上
 */
export function allocateClaimIds(db: Db, prefix: string, n: number, dir = paths.claimsDir): string[] {
  const re = new RegExp(`^claim-${prefix}-(\\d+)$`);
  const taken = new Set<string>([
    ...(db.prepare('SELECT id FROM claims').all() as { id: string }[]).map((r) => r.id),
    ...(fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => f.replace(/\.(json|ya?ml)$/, '')) : []),
  ]);
  let max = 0;
  for (const id of taken) {
    const m = re.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return Array.from({ length: n }, (_, i) => `claim-${prefix}-${String(max + i + 1).padStart(3, '0')}`);
}

export interface CreatedClaim {
  id: string;
  file: string;
}

/**
 * 一批要点一次提交。调用方已经用契约校验过每一条（`Claim.parse`）。
 *
 * 一批而不是逐条：从旧简历导入时勾了八条，写到第五条失败，
 * 留下五条半是一种没人能解释的状态。
 */
export function writeNewClaims(db: Db, claims: Claim[], note: string, dir = paths.claimsDir): CreatedClaim[] {
  if (claims.length === 0) return [];
  if (db.inTransaction) throw new NestedTransactionNotAllowed(claims[0]!.id);
  fs.mkdirSync(dir, { recursive: true });

  const exists = db.prepare('SELECT 1 FROM claims WHERE id = ?');
  const staged: { claim: Claim; file: string; staged: string; afterSha: string; opId: string }[] = [];
  try {
    for (const c of claims) {
      const file = path.join(dir, `${c.id}.json`);
      if (fs.existsSync(file) || exists.get(c.id)) throw new ClaimIdTaken(c.id);
      const content = `${JSON.stringify(c, null, 2)}\n`;
      staged.push({ claim: c, file, staged: stageFile(file, content), afterSha: sha256(content), opId: newId('op-') });
    }

    const cols = Object.keys(claimRow(claims[0]!, ''));
    const insClaim = db.prepare(
      `INSERT INTO claims (${cols.join(',')}) VALUES (${cols.map((k) => `@${k}`).join(',')})`,
    );
    db.transaction(() => {
      for (const s of staged) {
        insClaim.run(claimRow(s.claim, s.file));
        // old_value 记 null：没有「改动前」，这条事件也就撤销不了 —— 不要的要点改成「不采用」
        db.prepare(
          `INSERT INTO claim_events (claim_id, field, old_value, new_value, source, note)
           VALUES (?, 'verification_status', NULL, ?, 'manual', ?)`,
        ).run(s.claim.id, s.claim.verification_status, note);
        db.prepare(
          `INSERT INTO file_ops (op_id, file, before_sha, after_sha, staged_path, note)
           VALUES (?, ?, NULL, ?, ?, ?)`,
        ).run(s.opId, s.file, s.afterSha, s.staged, `${s.claim.id}.create`);
      }
    })();
  } catch (e) {
    for (const s of staged) fs.rmSync(s.staged, { force: true }); // 提交前失败：当没发生过
    throw e;
  }

  // 提交之后不再回滚：发布失败由启动时的恢复补完
  for (const s of staged) publishOp(db, s.opId, s.staged, s.file);
  return staged.map((s) => ({ id: s.claim.id, file: s.file }));
}
