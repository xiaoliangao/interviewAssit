import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  UnknownEventType,
  applyEventProposals,
  logApplicationEvent,
  openDb,
  proposeEvents,
  type Db,
} from '@assit/core';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-mp-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 造一条投递，带上岗位链接 —— 邮件靠链接域名反查是哪家。 */
function seedApplication(id: string, company: string, url: string, sentAt = '2026-09-01T10:00:00.000Z'): string {
  db.prepare('INSERT OR IGNORE INTO companies (id, canonical_name) VALUES (?,?)').run(`co-${company}`, company);
  db.prepare(
    `INSERT INTO jobs (id, company_id, identity_key, title_norm, title_raw)
     VALUES (?,?,?,?,?)`,
  ).run(`job-${id}`, `co-${company}`, `k-${id}`, '后端工程师', '后端工程师');
  db.prepare(
    `INSERT INTO postings (id, job_id, platform, platform_job_id, url, jd_sha256, collected_at)
     VALUES (?,?,?,?,?,?, datetime('now'))`,
  ).run(`po-${id}`, `job-${id}`, 'api', id, url, 'sha');
  db.prepare(
    `INSERT INTO applications (id, posting_id, company_id, application_key, channel,
                               resume_sha256, jd_sha256, sent_at, confirmed_by_user, status)
     VALUES (?,?,?,?,?,?,?,?,1,'sent')`,
  ).run(id, `po-${id}`, `co-${company}`, `${company}:backend`, 'online', 'r', 'j', sentAt);
  return id;
}

const mail = (over: Partial<Record<string, string>> = {}) => ({
  messageId: 'm1', from: 'hr@bytedance.com', subject: '面试邀请：请确认时间',
  date: '2026-09-10T09:00:00.000Z', ...over,
} as any);

describe('邮件 → 事件提议', () => {
  it('按发件域匹配到投递，二级域相同就算同一家', () => {
    seedApplication('a1', '字节跳动', 'https://jobs.bytedance.com/x/123');
    const [p] = proposeEvents(db, [mail()]);
    expect(p!.eventType).toBe('interview');
    expect(p!.applicationId).toBe('a1');
    expect(p!.blocked).toBe('');
  });

  it('匹配不上就不写 —— 挂到无关投递上比没有这条事件糟得多', () => {
    seedApplication('a1', '字节跳动', 'https://jobs.bytedance.com/x/123');
    const [p] = proposeEvents(db, [mail({ from: 'hr@somewhere-else.com' })]);
    expect(p!.applicationId).toBeNull();
    expect(p!.blocked).toContain('没有匹配到投递');
  });

  it('规则判不出类别时明说「该问模型了」，不硬猜', () => {
    seedApplication('a1', '字节跳动', 'https://jobs.bytedance.com/x/123');
    const [p] = proposeEvents(db, [mail({ subject: '关于下周的一些安排' })]);
    expect(p!.applicationId).toBeNull();
    expect(p!.blocked).toContain('模型');
  });

  it('猎头主动来信不挂到任何一条投递上', () => {
    seedApplication('a1', '字节跳动', 'https://jobs.bytedance.com/x/123');
    const [p] = proposeEvents(db, [mail({ subject: '有个机会想和您聊聊，方便加个微信吗' })]);
    expect(p!.applicationId).toBeNull();
  });

  it('同公司多条投递时挂最近那条，而且把歧义说出来', () => {
    seedApplication('old', '字节跳动', 'https://jobs.bytedance.com/x/1', '2026-08-01T10:00:00.000Z');
    seedApplication('new', '字节跳动', 'https://jobs.bytedance.com/x/2', '2026-09-05T10:00:00.000Z');
    const [p] = proposeEvents(db, [mail()]);
    expect(p!.applicationId).toBe('new');
    expect(p!.candidates).toBe(2);

    const r = applyEventProposals(db, [p!]);
    expect(r.ambiguous).toBe(1);
    const ev = db.prepare('SELECT detail FROM application_events WHERE source = ?').get('email') as any;
    expect(ev.detail).toContain('2 条投递');
  });
});

describe('写入的事件一律待确认', () => {
  it('confirmed_by_user = 0，且投递状态不变', () => {
    seedApplication('a1', '字节跳动', 'https://jobs.bytedance.com/x/123');
    applyEventProposals(db, proposeEvents(db, [mail()]));
    const ev = db.prepare('SELECT confirmed_by_user c FROM application_events WHERE source=?').get('email') as any;
    expect(ev.c).toBe(0);
    expect((db.prepare('SELECT status FROM applications WHERE id=?').get('a1') as any).status).toBe('sent');
  });

  it('同一封信扫两次不会写两条', () => {
    seedApplication('a1', '字节跳动', 'https://jobs.bytedance.com/x/123');
    applyEventProposals(db, proposeEvents(db, [mail()]));
    const second = applyEventProposals(db, proposeEvents(db, [mail()]));
    expect(second.written).toBe(0);
    expect(second.skipped[0]!.reason).toContain('已经提议过');
  });

  it('挡下的条目会带原因回来，不是静默消失', () => {
    seedApplication('a1', '字节跳动', 'https://jobs.bytedance.com/x/123');
    const r = applyEventProposals(db, proposeEvents(db, [mail({ from: 'x@nowhere.com' })]));
    expect(r.written).toBe(0);
    expect(r.skipped).toHaveLength(1);
  });
});

describe('事件类型是封闭词表', () => {
  it('拼错的类型直接抛 —— 它会变成一个查不到的投递状态', () => {
    seedApplication('a1', '字节跳动', 'https://jobs.bytedance.com/x/1');
    expect(() => logApplicationEvent(db, 'a1', { type: 'intervew', source: 'user' }))
      .toThrow(UnknownEventType);
  });

  it('往不存在的投递上写事件要报错', () => {
    expect(() => logApplicationEvent(db, 'nope', { type: 'interview', source: 'user' }))
      .toThrow(/找不到投递记录/);
  });

  it('确认的事件会改投递状态，未确认的不会', () => {
    seedApplication('a1', '字节跳动', 'https://jobs.bytedance.com/x/1');
    logApplicationEvent(db, 'a1', { type: 'interview', source: 'user', confirmed: false });
    expect((db.prepare('SELECT status FROM applications WHERE id=?').get('a1') as any).status).toBe('sent');
    logApplicationEvent(db, 'a1', { type: 'interview', source: 'user', confirmed: true });
    expect((db.prepare('SELECT status FROM applications WHERE id=?').get('a1') as any).status).toBe('interview');
  });
});
