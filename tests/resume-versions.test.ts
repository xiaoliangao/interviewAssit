import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CannotAdopt,
  adoptVersion,
  adoptedFor,
  diffVersions,
  getVersion,
  listVersions,
  generateResume,
  loadFactsOrThrow,
  openDb,
  syncFacts,
  putArtifact,
  setClaimField,
  staleReasons,
  unadoptVersion,
  versionBullets,
  type Db,
} from '../packages/core/src/index.js';
import { seedClaimFile, seedProfileFile, recordApp } from './helpers.js';

/**
 * 简历采用与版本冻结（plan S1.2）。
 *
 * 三件事在这里验：
 *
 *   1. 采用是一个明确的动作，而且挡得住不该投出去的东西（草稿、没渲染出来的）。
 *   2. 改了事实之后，还没投的旧草稿要显示失效 —— 而且说得出是哪条主张变了。
 *   3. 已经投出去的那一版不受影响。历史是历史。
 */

let dir: string;
let db: Db;

/** 造一版简历。不跑真正的生成流程 —— 这里验的是版本与采用，不是排版。 */
function makeVersion(
  id: string,
  opts: { jobId?: string; mode?: string; rendered?: string | null; bullets?: [string, string][]; createdAt?: string } = {},
): string {
  const rendered = opts.rendered === undefined ? 'sha-pdf-1' : opts.rendered;
  db.prepare(
    `INSERT INTO resume_versions (id, label, target_role, format, jd_sha256, rendered_sha256,
                                  job_id, mode, template, profile_version, created_at)
     VALUES (?,?,?,'pdf','jd-sha',?,?,?,'classic','facts-v1',?)`,
  ).run(
    id, `${id} 标签`, 'backend', rendered, opts.jobId ?? null, opts.mode ?? 'final',
    opts.createdAt ?? '2026-09-01T00:00:00Z',
  );
  // resume_bullets.claim_id 有外键指向 claims：一条 bullet 不可能引用
  // 一条不存在的主张。缺哪条就先造哪条。
  const bl = opts.bullets ?? [['claim-proj-001', '重构订单服务库存扣减链路，消除并发超卖']];
  for (const [claimId] of bl) {
    const has = db.prepare('SELECT 1 FROM claims WHERE id = ?').get(claimId);
    if (!has) seedClaimFile(db, dir, { id: claimId, source_fact: `${claimId} 的事实` });
  }
  bl.forEach(([claimId, text], i) => {
    db.prepare(
      `INSERT INTO resume_bullets (id, resume_version_id, claim_id, section, text, sort_order)
       VALUES (?,?,?,'项目经历',?,?)`,
    ).run(`b-${id}-${i}`, id, claimId, text, i);
  });
  return id;
}

/** 一个能投的岗位：公司 → 岗位 → 挂牌，外加 JD 存档。 */
function seedJob(): { jobId: string; postingId: string } {
  const jd = putArtifact(db, 'jd', 'jd.md', '招后端，要 Go 和 MySQL');
  db.prepare("INSERT INTO companies (id, canonical_name) VALUES ('co1','杭州盈通网络科技有限公司')").run();
  db.prepare(
    `INSERT INTO jobs (id, company_id, identity_key, title_norm, title_raw, city)
     VALUES ('j1','co1','k1','后端开发工程师','后端开发工程师','杭州')`,
  ).run();
  db.prepare(
    `INSERT INTO postings (id, job_id, platform, platform_job_id, jd_sha256)
     VALUES ('p1','j1','boss','b-1',?)`,
  ).run(jd.sha256);
  // preflight 取的是 posting_jd_history 的最新一条，不是 postings.jd_sha256 ——
  // 「这个岗位改过几次 JD」要能逐版回看，所以真源在历史表上
  db.prepare("INSERT INTO posting_jd_history (posting_id, jd_sha256) VALUES ('p1', ?)").run(jd.sha256);
  return { jobId: 'j1', postingId: 'p1' };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-rv-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
  // id 的形状事实库是校验的（claim-proj-003 那样），测试走同一条校验
  seedClaimFile(db, dir, { id: 'claim-proj-001' });
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('采用：把一版钉死成「要发出去的那一份」', () => {
  it('采用之后能查到当前是哪一版', () => {
    const { jobId } = seedJob();
    makeVersion('v1', { jobId });
    expect(adoptedFor(db, jobId)).toBeNull();

    adoptVersion(db, 'v1');
    const cur = adoptedFor(db, jobId);
    expect(cur?.id).toBe('v1');
    expect(cur?.adoptedAt).toBeTruthy();
  });

  it('草稿采用不了，而且说清下一步做什么', () => {
    // draft 会把还没确认的主张也放进去，还可能带着【待补】占位符。
    // 那种东西投出去就是直接的事故。
    makeVersion('v1', { mode: 'draft' });
    let msg = '';
    try {
      adoptVersion(db, 'v1');
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('预览版');
    expect(msg).toMatch(/正式版/);
  });

  it('没渲染出文件的采用不了', () => {
    // PDF 出不来时生成流程会退回存 HTML，那一版没有能发出去的字节
    makeVersion('v1', { rendered: null });
    expect(() => adoptVersion(db, 'v1')).toThrow(CannotAdopt);
  });

  it('后采用的那版覆盖先前的', () => {
    // 改完事实重新生成再采用是常规操作，不该要求先取消旧的
    const { jobId } = seedJob();
    makeVersion('v1', { jobId, createdAt: '2026-09-01T00:00:00Z' });
    makeVersion('v2', { jobId, createdAt: '2026-09-02T00:00:00Z' });
    adoptVersion(db, 'v1');
    adoptVersion(db, 'v2');
    expect(adoptedFor(db, jobId)?.id).toBe('v2');
  });

  it('没投出去的可以取消采用', () => {
    const { jobId } = seedJob();
    makeVersion('v1', { jobId });
    adoptVersion(db, 'v1');
    unadoptVersion(db, 'v1');
    expect(adoptedFor(db, jobId)).toBeNull();
  });
});

describe('改了事实：待发的旧草稿失效，历史投递不变', () => {
  it('引用的主张改了责任等级，这一版就显示失效，并说得出是哪条', () => {
    // 「变了」这个答案没法行动 —— 要说出变的是哪条、从什么变成了什么
    makeVersion('v1');
    expect(staleReasons(db, 'v1')).toEqual([]);

    setClaimField(db, 'claim-proj-001', 'responsibility_level', '参与', { source: 'manual', note: '测试里直接改' });

    const reasons = staleReasons(db, 'v1');
    expect(reasons.length).toBe(1);
    expect(reasons[0]).toContain('claim-proj-001');
    expect(reasons[0]).toContain('参与程度');
    expect(reasons[0]).toContain('参与');
  });

  it('改的是没被引用的主张，不影响这一版', () => {
    // 「全都亮红灯」的提示等于没有提示
    seedClaimFile(db, dir, { id: 'claim-proj-002', source_fact: '另一件事' });
    makeVersion('v1', { bullets: [['claim-proj-001', '第一条']] });

    setClaimField(db, 'claim-proj-002', 'responsibility_level', '参与', { source: 'manual', note: '测试里直接改' });
    expect(staleReasons(db, 'v1')).toEqual([]);
  });

  it('从事实文件里删掉一条主张，引用它的版本跟着失效', () => {
    // 主张不会被物理删除（它可能正被某份已投出去的简历引用），
    // 从文件里移除会变成一条「确认状态 → 不采用」的事件。
    // 这一条验的就是那条事件确实能让引用它的版本显示失效。
    const c = seedClaimFile(db, dir, { id: 'claim-proj-009', source_fact: '要被删掉的那条' });
    makeVersion('v1', { bullets: [['claim-proj-009', '基于 c9 的一句话']] });
    expect(staleReasons(db, 'v1')).toEqual([]);

    fs.rmSync(c.file);
    syncFacts(db, loadFactsOrThrow());

    const reasons = staleReasons(db, 'v1');
    expect(reasons.length).toBe(1);
    expect(reasons[0]).toContain('claim-proj-009');
    expect(reasons[0]).toContain('不采用');
  });

  it('列表里每一版各自带着自己的失效理由', () => {
    seedClaimFile(db, dir, { id: 'claim-proj-002', source_fact: '第二条的事实' });
    makeVersion('v1', { bullets: [['claim-proj-001', '第一条']] });
    makeVersion('v2', { bullets: [['claim-proj-002', '第二条']] });

    setClaimField(db, 'claim-proj-002', 'responsibility_level', '参与', { source: 'manual', note: '测试里直接改' });

    const byId = new Map(listVersions(db).map((r) => [r.id, r]));
    expect(byId.get('v1')!.staleReasons).toEqual([]);
    expect(byId.get('v2')!.staleReasons.length).toBe(1);
  });

  it('已经投出去的那一版：失效标记不改任何已经发生的事', () => {
    const { jobId, postingId } = seedJob();
    makeVersion('v1', { jobId });
    adoptVersion(db, 'v1');

    const pdf = Buffer.from('%PDF-1.4 当时真的发出去的那份');
    const app = recordApp(db, {
      postingId,
      channel: 'boss',
      resumePdf: pdf,
      confirmedByUser: true,
      resumeVersionId: 'v1',
    });

    const before = db
      .prepare('SELECT resume_sha256, resume_version_id FROM applications WHERE id = ?')
      .get(app.id) as { resume_sha256: string; resume_version_id: string };
    const bulletsBefore = versionBullets(db, 'v1').map((b) => b.text);

    // 事实变了
    setClaimField(db, 'claim-proj-001', 'responsibility_level', '参与', { source: 'manual', note: '测试里直接改' });

    expect(staleReasons(db, 'v1').length).toBe(1);
    const after = db
      .prepare('SELECT resume_sha256, resume_version_id FROM applications WHERE id = ?')
      .get(app.id) as { resume_sha256: string; resume_version_id: string };
    expect(after).toEqual(before);
    // 当时那几条 bullet 的文案一个字没变
    expect(versionBullets(db, 'v1').map((b) => b.text)).toEqual(bulletsBefore);
  });

  it('投出去过的版本不能取消采用', () => {
    const { jobId, postingId } = seedJob();
    makeVersion('v1', { jobId });
    adoptVersion(db, 'v1');
    recordApp(db, {
      postingId,
      channel: 'boss',
      resumePdf: Buffer.from('%PDF'),
      confirmedByUser: true,
      resumeVersionId: 'v1',
    });
    // 投递记录指着它。取消的话，「这次投递用的是哪一版」就指向一版
    // 被标记成「没在用」的简历
    expect(() => unadoptVersion(db, 'v1')).toThrow(/已用于 1 次投递/);
  });
});

describe('投递记录能走回到实际文案和主张', () => {
  it('从投递 → 版本 → bullet → claim 这条路是通的', () => {
    // 这是 S1.2 的验收：记录投递要携带同一个 PDF hash、claim 和实际文案
    const { jobId, postingId } = seedJob();
    makeVersion('v1', {
      jobId,
      bullets: [
        ['claim-proj-001', '重构订单服务库存扣减链路，消除并发超卖'],
        ['claim-proj-001', '第二条同一主张的不同讲法'],
      ],
    });
    adoptVersion(db, 'v1');
    const pdf = Buffer.from('%PDF-1.4 真的那份');
    const app = recordApp(db, {
      postingId,
      channel: 'boss',
      resumePdf: pdf,
      confirmedByUser: true,
      resumeVersionId: 'v1',
    });

    const row = db
      .prepare('SELECT resume_version_id v, resume_sha256 s FROM applications WHERE id = ?')
      .get(app.id) as { v: string; s: string };
    expect(row.v).toBe('v1');
    // 快照里的简历 hash 就是这条投递记着的那个
    expect(app.snapshots.find((x) => x.kind === 'resume')!.sha256).toBe(row.s);

    const bullets = versionBullets(db, row.v);
    expect(bullets.map((b) => b.text)).toEqual([
      '重构订单服务库存扣减链路，消除并发超卖',
      '第二条同一主张的不同讲法',
    ]);
    expect(bullets.every((b) => b.claimId === 'claim-proj-001')).toBe(true);
    // 主张现在长什么样也拿得到 —— 用来看「当时这么写，现在这条已经变了」
    expect(bullets[0]!.claimNow?.level).toBe('主导方案或交付');
  });

  it('版本行上带着投出去过几次', () => {
    const { jobId, postingId } = seedJob();
    makeVersion('v1', { jobId });
    adoptVersion(db, 'v1');
    expect(getVersion(db, 'v1')!.sentCount).toBe(0);
    recordApp(db, {
      postingId, channel: 'boss', resumePdf: Buffer.from('%PDF'),
      confirmedByUser: true, resumeVersionId: 'v1',
    });
    expect(getVersion(db, 'v1')!.sentCount).toBe(1);
  });
});

describe('两版差异', () => {
  it('按主张对齐，认得出增、删、改、挪', () => {
    // 简历的单位是「一条主张怎么讲」，不是「第三行是什么」
    makeVersion('v1', {
      bullets: [['claim-proj-001', '原来的讲法'], ['claim-proj-002', '要被删掉的'], ['claim-proj-003', '要挪位置的']],
    });
    makeVersion('v2', {
      bullets: [['claim-proj-003', '要挪位置的'], ['claim-proj-001', '改过的讲法'], ['claim-proj-004', '新加的']],
    });

    const d = diffVersions(db, 'v1', 'v2');
    const by = new Map(d.bullets.map((b) => [b.claimId, b]));
    expect(by.get('claim-proj-001')!.kind).toBe('changed');
    expect(by.get('claim-proj-001')!.before).toBe('原来的讲法');
    expect(by.get('claim-proj-001')!.after).toBe('改过的讲法');
    expect(by.get('claim-proj-002')!.kind).toBe('removed');
    expect(by.get('claim-proj-004')!.kind).toBe('added');
    expect(by.get('claim-proj-003')!.kind).toBe('moved');
    expect(d.changeCount).toBe(4);
  });

  it('一模一样的两版：没有变化', () => {
    makeVersion('v1', { bullets: [['claim-proj-001', '同一句']] });
    makeVersion('v2', { bullets: [['claim-proj-001', '同一句']] });
    const d = diffVersions(db, 'v1', 'v2');
    expect(d.changeCount).toBe(0);
    expect(d.bullets[0]!.kind).toBe('same');
  });

  it('变化排在前面 —— 没变的不该占着屏幕最上面', () => {
    makeVersion('v1', { bullets: [['claim-proj-001', '没变'], ['claim-proj-002', '变了之前']] });
    makeVersion('v2', { bullets: [['claim-proj-001', '没变'], ['claim-proj-002', '变了之后']] });
    const d = diffVersions(db, 'v1', 'v2');
    expect(d.bullets[0]!.kind).toBe('changed');
    expect(d.bullets[d.bullets.length - 1]!.kind).toBe('same');
  });

  it('两版针对的 JD 不同要标出来', () => {
    // 拿针对 A 家 JD 的简历去比针对 B 家的，差异本身说明不了什么
    makeVersion('v1');
    db.prepare("INSERT INTO resume_versions (id, label, format, jd_sha256, rendered_sha256, mode) VALUES ('v2','另一份','pdf','jd-sha-2','sha-pdf-2','final')").run();
    db.prepare("INSERT INTO resume_bullets (id, resume_version_id, claim_id, section, text, sort_order) VALUES ('b-v2','v2','claim-proj-001','项目经历','另一句',0)").run();
    expect(diffVersions(db, 'v1', 'v2').sameJd).toBe(false);
    expect(diffVersions(db, 'v1', 'v1').sameJd).toBe(true);
  });
});

/**
 * 走真实生成路径的失效判断（2026-09-21 补）。
 *
 * 上面那些用 `makeVersion` 造版本，`created_at` 写死成 2026-09-01 ——
 * 一个过去的日期，所以「现在」发生的事件永远比它大。**这个夹具绕过了
 * 真正的难点**：真实生成时 `created_at` 就是此刻，而它和 `claim_events.occurred_at`
 * 都是 `datetime('now')`，秒级精度。
 *
 * 于是「生成完立刻改一条主张」这个再常见不过的动作落在同一秒里，
 * 原来的 `occurred_at > created_at` 比出来是 false —— 版本显示「没过时」，
 * 而它引用的事实已经变了。0021 迁移把判断换成了 claim_events 的 id 水位线。
 */
describe('失效判断不靠时间戳精度', () => {
  const stubPdf = async (_html: string, out: string): Promise<{ ok: true; pdfPath: string }> => {
    fs.writeFileSync(out, '%PDF-1.4 fixture');
    return { ok: true, pdfPath: out };
  };

  it('真生成一版，紧接着改引用的主张 —— 同一秒内也要显示失效', async () => {
    const r = await generateResume(db, loadFactsOrThrow(), {
      jdText: '重构订单服务库存扣减链路，消除并发超卖。熟悉 Go。',
      mode: 'final', rewrite: false, label: '同秒', pdf: stubPdf,
    });
    expect(staleReasons(db, r.resumeVersionId)).toEqual([]);

    // 中间不等待。改动几乎必然和上面的生成落在同一秒
    setClaimField(db, 'claim-proj-001', 'responsibility_level', '参与', {
      source: 'manual', note: '测试：生成完立刻改',
    });

    const reasons = staleReasons(db, r.resumeVersionId);
    expect(reasons.length).toBe(1);
    expect(reasons[0]).toContain('claim-proj-001');
    expect(reasons[0]).toContain('参与程度');
  });

  it('生成之前的改动不算 —— 水位线记的是生成那一刻', async () => {
    setClaimField(db, 'claim-proj-001', 'candidate_wording', '生成前就改好的说法', {
      source: 'manual', note: '测试：生成前改',
    });
    const r = await generateResume(db, loadFactsOrThrow(), {
      jdText: '重构订单服务库存扣减链路，消除并发超卖。熟悉 Go。',
      mode: 'final', rewrite: false, label: '生成前改过', pdf: stubPdf,
    });
    expect(staleReasons(db, r.resumeVersionId)).toEqual([]);
  });
});
