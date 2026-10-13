import type { Db } from '../db/index.js';

/**
 * 简历版本：列表、采用、过期判定、两版差异（plan S1.2）。
 *
 * ## 采用是一个动作，不是一个属性
 *
 * 生成一版简历很便宜，所以你会生成很多版：换个模板、换个目标职能、
 * 改完一条主张再来一遍。它们全都躺在同一个文件夹里，文件名长得差不多。
 * 「采用」把其中一版钉死成「这就是我要发给这家的那一份」，于是记录投递时
 * 不需要你再去文件夹里认一次 —— 认错一份不会有任何提示，而三个月后
 * 你复盘时看到的就是错的那份。
 *
 * 采用不改任何内容，只是盖章。内容在生成的那一刻就已经冻住了
 * （`resume_bullets` 存着每条 bullet 的实际文案，`artifacts` 存着 PDF 字节）。
 *
 * ## 过期判定用事件，不用 hash
 *
 * 「这版草稿还能不能投」等价于「它引用的事实后来变了没有」。
 * 存一个指纹再比对当然也能算出是/否，但那个答案没法行动 ——
 * 你只知道「变了」，不知道变的是哪条、变成了什么。
 *
 * 这个项目本来就有账本：`claim_events` 记着每条主张的每次改动和时间。
 * 所以直接查「这一版用到的主张里，有哪些在生成之后发生过改动」，
 * 得到的是一句能读的话：「c1 的责任等级从『主导方案或交付』降成了『参与』」。
 *
 * 「主张被删了」不用单独处理：主张从来不会被物理删除（它可能正被某份
 * 已投出去的简历引用），从文件里移除会变成一条 `verification_status → 不采用`
 * 的事件，而那条事件这里本来就看得见。
 *
 * ## 历史投递不受影响
 *
 * 过期只是一个显示状态，它不改任何已经发生的事：已经投出去的那一版
 * 连同它的 PDF 字节和 bullet 文案原样留着。一版简历过期的意思是
 * 「别再拿这一版去投」，不是「当时投的那次有问题」。
 */

export interface ResumeVersionRow {
  id: string;
  label: string;
  jobId: string | null;
  company: string | null;
  jobTitle: string | null;
  targetRole: string | null;
  mode: string | null;
  template: string | null;
  jdSha256: string | null;
  renderedSha256: string | null;
  createdAt: string;
  adoptedAt: string | null;
  bulletCount: number;
  /** 这一版有没有被真的投出去过。投过的版本不能取消采用 */
  sentCount: number;
  /** 生成之后引用的事实变过。为空表示还新鲜 */
  staleReasons: string[];
}

const SELECT = `
  SELECT rv.id, rv.label, rv.job_id jobId, rv.target_role targetRole, rv.mode, rv.template,
         rv.jd_sha256 jdSha256, rv.rendered_sha256 renderedSha256,
         rv.created_at createdAt, rv.adopted_at adoptedAt,
         c.canonical_name company, j.title_raw jobTitle,
         (SELECT COUNT(*) FROM resume_bullets b WHERE b.resume_version_id = rv.id) bulletCount,
         (SELECT COUNT(*) FROM applications a WHERE a.resume_version_id = rv.id) sentCount
    FROM resume_versions rv
    LEFT JOIN jobs j ON j.id = rv.job_id
    LEFT JOIN companies c ON c.id = j.company_id`;

type Raw = Omit<ResumeVersionRow, 'staleReasons'>;

/**
 * 这一版引用的事实，在生成之后变过什么。
 *
 * 只看这一版真正用到的那几条主张 —— 改了一条没被引用的主张，
 * 不该让一份好草稿显示成过期（那种「全都亮红灯」的提示等于没有提示）。
 */
export function staleReasons(db: Db, versionId: string): string[] {
  const v = db
    .prepare('SELECT created_at, claim_event_watermark watermark FROM resume_versions WHERE id = ?')
    .get(versionId) as { created_at: string; watermark: number | null } | undefined;
  if (!v) return [];

  // 有水位线就按事件 id 比 —— 精确，且不受时钟影响。
  // 没有（0021 迁移之前生成的老版本）退回按时间戳比：那是秒级精度，
  // 「生成完同一秒内改的」会漏掉，但总比把存量行全判成失效强。
  const byWatermark = v.watermark !== null;
  const events = db
    .prepare(
      `SELECT e.claim_id claimId, e.field, e.old_value oldValue, e.new_value newValue, e.occurred_at occurredAt
         FROM claim_events e
        WHERE ${byWatermark ? 'e.id > ?' : 'e.occurred_at > ?'}
          AND e.claim_id IN (SELECT DISTINCT claim_id FROM resume_bullets WHERE resume_version_id = ?)
        ORDER BY e.id`,
    )
    .all(byWatermark ? v.watermark : v.created_at, versionId) as {
    claimId: string;
    field: string;
    oldValue: string | null;
    newValue: string | null;
  }[];

  const out: string[] = [];
  for (const e of events) {
    const from = e.oldValue?.trim() || '（空）';
    const to = e.newValue?.trim() || '（空）';
    const short = (s: string): string => (s.length > 40 ? `${s.slice(0, 40)}…` : s);
    out.push(`${e.claimId} 的${fieldLabel(e.field)}：${short(from)} → ${short(to)}`);
  }

  return out;
}

function fieldLabel(field: string): string {
  return (
    {
      responsibility_level: '参与程度',
      verification_status: '核实状态',
      candidate_wording: '简历措辞',
      boundary: '个人贡献',
      interview_details: '核对清单',
      last_verified: '核实日期',
      visibility: '可见范围',
      metrics: '指标',
    }[field] ?? field
  );
}

export function listVersions(db: Db, opts: { jobId?: string; limit?: number } = {}): ResumeVersionRow[] {
  const where = opts.jobId ? ' WHERE rv.job_id = ?' : '';
  const args = opts.jobId ? [opts.jobId, opts.limit ?? 50] : [opts.limit ?? 50];
  const rows = db
    .prepare(`${SELECT}${where} ORDER BY rv.created_at DESC LIMIT ?`)
    .all(...args) as Raw[];
  return rows.map((r) => ({ ...r, staleReasons: staleReasons(db, r.id) }));
}

export function getVersion(db: Db, id: string): ResumeVersionRow | null {
  const r = db.prepare(`${SELECT} WHERE rv.id = ?`).get(id) as Raw | undefined;
  return r ? { ...r, staleReasons: staleReasons(db, r.id) } : null;
}

export interface VersionBullet {
  claimId: string;
  section: string;
  text: string;
  sortOrder: number;
  /** 主张现在的样子。和 text 不一致说明这一版是按旧措辞出的 */
  claimNow: { wording: string | null; level: string; status: string } | null;
}

export function versionBullets(db: Db, id: string): VersionBullet[] {
  return db
    .prepare(
      `SELECT b.claim_id claimId, b.section, b.text, b.sort_order sortOrder,
              c.candidate_wording wording, c.responsibility_level level, c.verification_status status
         FROM resume_bullets b
         LEFT JOIN claims c ON c.id = b.claim_id
        WHERE b.resume_version_id = ?
        ORDER BY b.sort_order`,
    )
    .all(id)
    .map((r) => {
      const row = r as Record<string, unknown>;
      return {
        claimId: row.claimId as string,
        section: row.section as string,
        text: row.text as string,
        sortOrder: row.sortOrder as number,
        claimNow: row.level
          ? {
              wording: (row.wording as string | null) ?? null,
              level: row.level as string,
              status: row.status as string,
            }
          : null,
      };
    });
}

export class CannotAdopt extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'CannotAdopt';
  }
}

/**
 * 采用一版简历。
 *
 * 两条拦截，都是为了挡住「投出去之后才发现」的那一类错误：
 *
 *   - 草稿不能采用。draft 模式会把待确认的主张也放进去，并留下
 *     【待补】这样的占位符。那种东西投出去就是直接的事故。
 *   - 没渲染出来的不能采用。PDF 没出来时生成流程会退回存 HTML，
 *     那一版没有能发出去的字节。
 */
export function adoptVersion(db: Db, id: string): ResumeVersionRow {
  const v = db
    .prepare('SELECT id, mode, rendered_sha256 rendered, job_id jobId FROM resume_versions WHERE id = ?')
    .get(id) as { id: string; mode: string | null; rendered: string | null; jobId: string | null } | undefined;
  if (!v) throw new CannotAdopt(`找不到该版本：${id}`);
  if (v.mode === 'draft') {
    throw new CannotAdopt(
      '预览版不能采用。\n' +
        '  预览版可能包含待确认的经历要点和待补充的占位符。\n' +
        '  请在「经历要点」中确认后，生成正式版。',
    );
  }
  if (!v.rendered) {
    throw new CannotAdopt('该版本没有生成 PDF，无法采用。');
  }
  db.prepare("UPDATE resume_versions SET adopted_at = datetime('now') WHERE id = ?").run(id);
  return getVersion(db, id)!;
}

/**
 * 取消采用。
 *
 * 已经投出去的那一版取消不了：投递记录指着它，而那条记录是历史。
 * 允许取消的话，「这次投递用的是哪一版」就会指向一版被标记成「没在用」的简历。
 */
export function unadoptVersion(db: Db, id: string): ResumeVersionRow {
  const sent = db
    .prepare('SELECT COUNT(*) c FROM applications WHERE resume_version_id = ?')
    .get(id) as { c: number };
  if (sent.c > 0) {
    throw new CannotAdopt(
      `该版本已用于 ${sent.c} 次投递，不能取消采用。\n` +
        '  如需更换，请生成并采用新版本，旧版本会保留在历史中。',
    );
  }
  db.prepare('UPDATE resume_versions SET adopted_at = NULL WHERE id = ?').run(id);
  return getVersion(db, id)!;
}

/** 某个岗位当前采用的是哪一版。没有就是 null。 */
export function adoptedFor(db: Db, jobId: string): ResumeVersionRow | null {
  const r = db
    .prepare(
      `${SELECT} WHERE rv.job_id = ? AND rv.adopted_at IS NOT NULL
        ORDER BY rv.adopted_at DESC LIMIT 1`,
    )
    .get(jobId) as Raw | undefined;
  return r ? { ...r, staleReasons: staleReasons(db, r.id) } : null;
}

export interface BulletDiff {
  claimId: string;
  section: string;
  kind: 'added' | 'removed' | 'changed' | 'moved' | 'same';
  before: string | null;
  after: string | null;
  beforeOrder: number | null;
  afterOrder: number | null;
}

export interface VersionDiff {
  a: ResumeVersionRow;
  b: ResumeVersionRow;
  bullets: BulletDiff[];
  /** 只算真正的变化，不含 same */
  changeCount: number;
  sameJd: boolean;
}

/**
 * 两版之间差在哪。
 *
 * 按 claim 对齐，不按行号 —— 简历的单位是「一条主张怎么讲」，
 * 而不是「第三行是什么」。顺序变了单独标 `moved`：换了顺序是真实的差异
 * （最上面那条是招聘方最可能读完的），但它和改了措辞不是一回事。
 */
export function diffVersions(db: Db, aId: string, bId: string): VersionDiff {
  const a = getVersion(db, aId);
  const b = getVersion(db, bId);
  if (!a || !b) throw new Error('要比较的版本不存在');

  const av = versionBullets(db, aId);
  const bv = versionBullets(db, bId);
  const byClaim = (xs: VersionBullet[]): Map<string, VersionBullet> =>
    new Map(xs.map((x) => [x.claimId, x]));
  const am = byClaim(av);
  const bm = byClaim(bv);

  const bullets: BulletDiff[] = [];
  for (const x of av) {
    const y = bm.get(x.claimId);
    if (!y) {
      bullets.push({
        claimId: x.claimId, section: x.section, kind: 'removed',
        before: x.text, after: null, beforeOrder: x.sortOrder, afterOrder: null,
      });
      continue;
    }
    const kind = x.text !== y.text ? 'changed' : x.sortOrder !== y.sortOrder ? 'moved' : 'same';
    bullets.push({
      claimId: x.claimId, section: y.section, kind,
      before: x.text, after: y.text, beforeOrder: x.sortOrder, afterOrder: y.sortOrder,
    });
  }
  for (const y of bv) {
    if (am.has(y.claimId)) continue;
    bullets.push({
      claimId: y.claimId, section: y.section, kind: 'added',
      before: null, after: y.text, beforeOrder: null, afterOrder: y.sortOrder,
    });
  }

  const rank = { added: 0, removed: 1, changed: 2, moved: 3, same: 4 };
  bullets.sort((p, q) => rank[p.kind] - rank[q.kind] || (p.afterOrder ?? p.beforeOrder ?? 0) - (q.afterOrder ?? q.beforeOrder ?? 0));

  return {
    a, b, bullets,
    changeCount: bullets.filter((x) => x.kind !== 'same').length,
    sameJd: a.jdSha256 === b.jdSha256,
  };
}
