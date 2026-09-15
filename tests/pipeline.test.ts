import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MissingApproval,
  funnel,
  getApproval,
  listQueue,
  provenance,
  putArtifact,
  openDb,
  queueJob,
  recordApproval,
  timeline,
  ucApply,
  unqueueJob,
  type Db,
} from '../packages/core/src/index.js';
import { recordApp } from './helpers.js';

/**
 * 投递管线（plan S1.3）。
 *
 * 最要紧的一条在授权上：`applications.confirmed_by_user` 那一列有
 * `CHECK (= 1)`，所以它恒为 1 —— 作为「这次真的有人批准过」的证据，
 * 它的价值是零。这一组验的是「真正能当证据的东西」长什么样，
 * 以及一条授权只能换一次投递（不做无人值守批量投递这件事要拦得住，
 * 而不只是写在文档里）。
 */

let dir: string;
let db: Db;

function seedPosting(id = 'p1', jobId = 'j1', company = 'co1'): string {
  const jd = putArtifact(db, 'jd', 'jd.md', `招后端 ${jobId}`);
  db.prepare('INSERT OR IGNORE INTO companies (id, canonical_name) VALUES (?, ?)')
    .run(company, `${company} 有限公司`);
  db.prepare(
    `INSERT INTO jobs (id, company_id, identity_key, title_norm, title_raw, city, role_family)
     VALUES (?,?,?,'后端开发工程师','后端开发工程师','杭州','backend')`,
  ).run(jobId, company, `k-${jobId}`);
  db.prepare(
    `INSERT INTO postings (id, job_id, platform, platform_job_id, jd_sha256)
     VALUES (?,?,'boss',?,?)`,
  ).run(id, jobId, `b-${id}`, jd.sha256);
  db.prepare('INSERT INTO posting_jd_history (posting_id, jd_sha256) VALUES (?, ?)').run(id, jd.sha256);
  return id;
}

const PDF = Buffer.from('%PDF-1.4 假的但字节是确定的');

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-pl-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('授权：能当证据的东西，不是一个恒为 1 的布尔', () => {
  it('每次投递都留下谁批的、在哪批的、批的是哪个挂牌', () => {
    const pid = seedPosting();
    const r = recordApp(db, { postingId: pid, channel: 'boss', resumePdf: PDF, confirmedByUser: true });

    const a = getApproval(db, r.approvalId)!;
    expect(a.actor).toBe('test');
    expect(a.gesture).toBeTruthy();
    expect(a.postingId).toBe(pid);
    expect(a.approvedAt).toBeTruthy();
    // 采用的材料 hash 也在授权里：单看这张表就知道当时发了什么
    expect(a.jdSha256).toBeTruthy();
    expect(a.resumeSha256).toBeTruthy();
    expect(a.usedBy).toBe(r.id);
  });

  it('空的批准主体直接拒绝 —— 说不清是谁批的授权没有意义', () => {
    const pid = seedPosting();
    expect(() => recordApproval(db, { actor: '  ', gesture: '点了按钮', postingId: pid }))
      .toThrow(MissingApproval);
    expect(() => recordApproval(db, { actor: 'cli', gesture: '', postingId: pid }))
      .toThrow(MissingApproval);
  });

  it('一条授权最多换一次投递 —— 这一条由数据库拦着', () => {
    // 「不做无人值守批量投递」不该只是文档里的一句话。
    // 想拿一次批准写出五十行的人会直接撞上唯一索引。
    const p1 = seedPosting('p1', 'j1', 'co1');
    const p2 = seedPosting('p2', 'j2', 'co2');
    const r1 = recordApp(db, { postingId: p1, channel: 'boss', resumePdf: PDF, confirmedByUser: true });

    const r2 = recordApp(db, { postingId: p2, channel: 'boss', resumePdf: PDF, confirmedByUser: true });
    expect(r2.approvalId).not.toBe(r1.approvalId);

    // 手动把第二条投递也指到第一条授权上：写不进去
    expect(() =>
      db.prepare('UPDATE applications SET approval_id = ? WHERE id = ?').run(r1.approvalId, r2.id),
    ).toThrow(/UNIQUE/i);
  });

  it('采用了一版、发出去的却是另一份文件，能查出来', () => {
    // 这正是「采用」要挡的错误：out/ 里躺着七八个名字差不多的 PDF
    const pid = seedPosting();
    db.prepare(
      `INSERT INTO resume_versions (id, label, format, jd_sha256, rendered_sha256, mode)
       VALUES ('v1','采用的那版','pdf','jd','sha-of-the-adopted-one','final')`,
    ).run();

    const r = recordApp(db, {
      postingId: pid, channel: 'boss',
      resumePdf: Buffer.from('%PDF 这是另一份文件'),
      confirmedByUser: true, resumeVersionId: 'v1',
    });

    const pv = provenance(db, r.id);
    expect(pv.approval?.resumeVersionId).toBe('v1');
    expect(pv.materialsMatch).toBe(false);
    expect(pv.mismatch.join(' ')).toContain('简历');
  });

  it('发出去的就是采用的那一版时，核对通过', () => {
    const pid = seedPosting();
    const stored = putArtifact(db, 'resume_pdf', 'resume.pdf', PDF);
    db.prepare(
      `INSERT INTO resume_versions (id, label, format, jd_sha256, rendered_sha256, mode)
       VALUES ('v1','采用的那版','pdf','jd',?,'final')`,
    ).run(stored.sha256);

    const r = recordApp(db, {
      postingId: pid, channel: 'boss', resumePdf: PDF,
      confirmedByUser: true, resumeVersionId: 'v1',
    });
    expect(provenance(db, r.id).materialsMatch).toBe(true);
  });
});

describe('时间线：每一步可回看', () => {
  it('投递本身是第一条，被驳回的也留着并标出来', () => {
    // 「我为什么没有这条事件」和「我有哪些事件」是同一个问题的两面。
    // 一封被驳回的约面邮件从界面上彻底消失的话，下次看到同一封信
    // 你还是不知道自己当初判断过什么。
    const pid = seedPosting();
    // 钉住投递时间：时间线按发生时间排，而 sentAt 默认是「现在」
    const r = recordApp(db, {
      postingId: pid, channel: 'boss', resumePdf: PDF, confirmedByUser: true,
      now: new Date('2026-09-01T00:00:00Z'),
    });

    ucApply.addEvent(db, { applicationId: r.id, type: 'interview', source: 'email', occurredAt: '2026-09-10T00:00:00Z' });
    const evs = db.prepare('SELECT id FROM application_events WHERE application_id = ? ORDER BY id').all(r.id) as { id: number }[];
    db.prepare("UPDATE application_events SET rejected_at = datetime('now') WHERE id = ?").run(evs[1]!.id);

    const tl = timeline(db, r.id);
    expect(tl.length).toBe(2);
    expect(tl[0]!.type).toBe('sent');
    expect(tl[1]!.type).toBe('interview');
    expect(tl[1]!.rejectedAt).toBeTruthy();
  });

  it('当前状态那一条被标出来，而且和状态归约用的是同一条', () => {
    const pid = seedPosting();
    const r = recordApp(db, {
      postingId: pid, channel: 'boss', resumePdf: PDF, confirmedByUser: true,
      now: new Date('2026-09-01T00:00:00Z'),
    });
    ucApply.addEvent(db, { applicationId: r.id, type: 'interview', source: 'email', occurredAt: '2026-09-10T00:00:00Z' });
    // 补记一封更早的邮件，不该改变「我现在走到哪了」
    ucApply.addEvent(db, { applicationId: r.id, type: 'replied', source: 'email', occurredAt: '2026-09-05T00:00:00Z' });

    const tl = timeline(db, r.id);
    const current = tl.find((e) => e.isCurrent)!;
    expect(current.type).toBe('interview');
    const status = (db.prepare('SELECT status FROM applications WHERE id = ?').get(r.id) as { status: string }).status;
    expect(status).toBe(current.type);
  });

  it('用户报告和平台回执分得开', () => {
    // 「我记得他说下周面」和「系统里躺着一封约面信」在可信度上差一个量级，
    // 而它们在漏斗里长得一模一样
    const pid = seedPosting();
    const r = recordApp(db, { postingId: pid, channel: 'boss', resumePdf: PDF, confirmedByUser: true });
    ucApply.addEvent(db, { applicationId: r.id, type: 'replied', source: 'user', occurredAt: '2026-09-06T00:00:00Z' });
    ucApply.addEvent(db, { applicationId: r.id, type: 'interview', source: 'email', occurredAt: '2026-09-07T00:00:00Z' });

    const tl = timeline(db, r.id);
    const byType = new Map(tl.map((e) => [e.type, e]));
    expect(byType.get('replied')!.externalEvidence).toBe(false);
    expect(byType.get('replied')!.sourceLabel).toBe('你自己记的');
    expect(byType.get('interview')!.externalEvidence).toBe(true);
    expect(byType.get('interview')!.sourceLabel).toBe('邮件回执');
  });

  it('发生时间和记录时间分开保留', () => {
    // 前者是事实（这件事什么时候发生的），后者是审计（这条什么时候进的库）。
    // 补记一封上周的邮件时，这两个必须不一样
    const pid = seedPosting();
    const r = recordApp(db, { postingId: pid, channel: 'boss', resumePdf: PDF, confirmedByUser: true });
    ucApply.addEvent(db, { applicationId: r.id, type: 'replied', source: 'email', occurredAt: '2026-09-01T00:00:00Z' });

    const e = timeline(db, r.id).find((x) => x.type === 'replied')!;
    // 存进去时归一成 ISO，所以比的是归一之后的形态
    expect(e.occurredAt).toBe(new Date('2026-09-01T00:00:00Z').toISOString());
    expect(e.recordedAt).not.toBe(e.occurredAt);
  });
});

describe('待投队列：从候选到 offer 的第一步', () => {
  it('入队、改备注、出队', () => {
    seedPosting();
    queueJob(db, 'j1', '朋友内推，周五前投');
    let q = listQueue(db);
    expect(q.length).toBe(1);
    expect(q[0]!.company).toContain('co1');
    expect(q[0]!.note).toBe('朋友内推，周五前投');

    queueJob(db, 'j1', '改主意了，先放着');
    q = listQueue(db);
    expect(q.length).toBe(1);
    expect(q[0]!.note).toBe('改主意了，先放着');

    unqueueJob(db, 'j1');
    expect(listQueue(db)).toEqual([]);
  });

  it('投完不自动出队 —— 出队要是你看得见的动作', () => {
    const pid = seedPosting();
    queueJob(db, 'j1');
    recordApp(db, { postingId: pid, channel: 'boss', resumePdf: PDF, confirmedByUser: true });

    const q = listQueue(db);
    expect(q.length).toBe(1);
    expect(q[0]!.applied).toBe(true);
  });

  it('按入队时间排，不按分数', () => {
    // 放进来的时候你已经做过一次判断了，再按分数重排等于把那次判断丢掉
    seedPosting('p1', 'j1', 'co1');
    seedPosting('p2', 'j2', 'co2');
    db.prepare(
      `INSERT INTO job_scores (id, job_id, profile_version, rubric_version, final_score, trace_json)
       VALUES ('s1','j1','p','r',50,'{}'), ('s2','j2','p','r',90,'{}')`,
    ).run();
    db.prepare("INSERT INTO job_queue (job_id, queued_at) VALUES ('j1','2026-09-01')").run();
    db.prepare("INSERT INTO job_queue (job_id, queued_at) VALUES ('j2','2026-09-02')").run();

    const q = listQueue(db);
    expect(q.map((x) => x.jobId)).toEqual(['j1', 'j2']);
    expect(q[0]!.score).toBe(50);
  });

  it('入队一个不存在的岗位直接报错，不静默写一行孤儿', () => {
    expect(() => queueJob(db, '不存在')).toThrow(/找不到岗位/);
  });
});

describe('漏斗按简历版本', () => {
  it('没记版本的单独成一档，不并进任何一版', () => {
    // 并进去会让某一版的分母凭空变大，而那正是这一维要看的数
    db.prepare(
      `INSERT INTO resume_versions (id, label, format, rendered_sha256, mode)
       VALUES ('v1','九月那版','pdf','sha','final')`,
    ).run();
    for (let i = 1; i <= 3; i++) {
      const pid = seedPosting(`p${i}`, `j${i}`, `co${i}`);
      recordApp(db, {
        postingId: pid, channel: 'boss', resumePdf: PDF, confirmedByUser: true,
        resumeVersionId: i <= 2 ? 'v1' : undefined,
      });
    }
    const buckets = funnel(db, 'version');
    const byKey = new Map(buckets.map((b) => [b.key, b]));
    expect(byKey.get('v1')!.label).toBe('九月那版');
    expect(byKey.get('v1')!.sent).toBe(2);
    expect(byKey.get('unversioned')!.sent).toBe(1);
  });

  it('样本少于 5 不给比率', () => {
    // 3 投 1 回显示成 33% 会让人真的据此改策略，而那个数字里没有信息
    db.prepare(
      `INSERT INTO resume_versions (id, label, format, rendered_sha256, mode)
       VALUES ('v1','九月那版','pdf','sha','final')`,
    ).run();
    const pid = seedPosting();
    const r = recordApp(db, {
      postingId: pid, channel: 'boss', resumePdf: PDF, confirmedByUser: true, resumeVersionId: 'v1',
    });
    ucApply.addEvent(db, { applicationId: r.id, type: 'replied', source: 'email' });

    const b = funnel(db, 'version').find((x) => x.key === 'v1')!;
    expect(b.sent).toBe(1);
    expect(b.replyRate).toBeNull();
  });
});
