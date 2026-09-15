import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyEventProposals,
  openDb,
  pipeline,
  proposeEvents,
  ucApply,
  ucIngest,
  type Db,
} from '@assit/core';
import { recordApp } from './helpers.js';

/**
 * 投递状态归约（code-review R04 / R05 的回归）。
 */

let dir: string;
let db: Db;
let appId: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-evt-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  const { postingId } = ucIngest.pasteJob(db, {
    jdText: '熟悉 Go，负责订单系统。',
    company: '某某科技', title: '后端工程师', url: 'https://jobs.example.com/1',
  });
  appId = recordApp(db, {
    postingId, channel: 'form', resumePdf: Buffer.from('%PDF-1.4 fixture'),
    confirmedByUser: true, now: new Date('2026-09-01T00:00:00Z'),
  }).id;
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const status = (): string => pipeline(db).find((a) => a.id === appId)!.status;

describe('状态按发生时间归约，不是「最后写入的那条」', () => {
  it('补确认一封更早的约面邮件，不会让 offer 倒退（R04）', () => {
    ucApply.addEvent(db, { applicationId: appId, type: 'offer', occurredAt: '2026-09-10T00:00:00Z' });
    ucApply.addEvent(db, {
      applicationId: appId, type: 'interview',
      occurredAt: '2026-09-05T00:00:00Z', source: 'email', confirmed: false,
    });
    expect(status()).toBe('offer');

    const pending = ucApply.listEvents(db, appId).find((e) => !e.confirmed)!;
    ucApply.confirmEvent(db, pending.id);
    // 补确认一封旧邮件是很正常的动作，它不该改变「我现在走到哪了」
    expect(status()).toBe('offer');
  });

  it('后发生的事件照常推进状态', () => {
    ucApply.addEvent(db, { applicationId: appId, type: 'interview', occurredAt: '2026-09-05T00:00:00Z' });
    ucApply.addEvent(db, { applicationId: appId, type: 'offer', occurredAt: '2026-09-10T00:00:00Z' });
    expect(status()).toBe('offer');
  });

  it('不是「取最大阶段」：offer 之后撤回就是撤回', () => {
    ucApply.addEvent(db, { applicationId: appId, type: 'offer', occurredAt: '2026-09-10T00:00:00Z' });
    ucApply.addEvent(db, { applicationId: appId, type: 'withdrawn', occurredAt: '2026-09-12T00:00:00Z' });
    expect(status()).toBe('withdrawn');
  });

  it('未确认的事件不参与归约', () => {
    ucApply.addEvent(db, {
      applicationId: appId, type: 'rejected',
      occurredAt: '2026-09-20T00:00:00Z', source: 'email', confirmed: false,
    });
    expect(status()).toBe('sent');
  });

  it('重复确认同一条是幂等的', () => {
    ucApply.addEvent(db, {
      applicationId: appId, type: 'interview',
      occurredAt: '2026-09-05T00:00:00Z', source: 'email', confirmed: false,
    });
    const e = ucApply.listEvents(db, appId).find((x) => !x.confirmed)!;
    ucApply.confirmEvent(db, e.id);
    ucApply.confirmEvent(db, e.id);
    expect(status()).toBe('interview');
    expect(ucApply.listEvents(db, appId).filter((x) => x.type === 'interview')).toHaveLength(1);
  });

  it('同一时刻的两条事件有稳定次序 —— 同样的数据不能给出两个答案', () => {
    ucApply.addEvent(db, { applicationId: appId, type: 'interview', occurredAt: '2026-09-10T00:00:00Z' });
    ucApply.addEvent(db, { applicationId: appId, type: 'assessment', occurredAt: '2026-09-10T00:00:00Z' });
    const first = status();
    for (let i = 0; i < 5; i++) expect(status()).toBe(first);
    // 同刻按写入顺序取后一条
    expect(first).toBe('assessment');
  });
});

describe('驳回是软删除，被驳回的提议不会自己长回来', () => {
  const mail = {
    messageId: 'mail-1', subject: '面试邀请', from: 'hr@example.com', date: '2026-09-08T00:00:00Z',
  };

  it('驳回后重放同一封信，不会再写一条（R05）', () => {
    const proposals = proposeEvents(db, [mail]);
    expect(applyEventProposals(db, proposals).written).toBe(1);

    const ev = ucApply.listEvents(db, appId).find((e) => !e.confirmed)!;
    expect(ucApply.rejectEvent(db, ev.id)).toBe(true);

    // 去重证据（message-id）留在那一行里，所以重放认得出来
    expect(applyEventProposals(db, proposals).written).toBe(0);
  });

  it('驳回的事件仍然查得到，只是不再参与状态和待办', () => {
    applyEventProposals(db, proposeEvents(db, [mail]));
    const ev = ucApply.listEvents(db, appId).find((e) => !e.confirmed)!;
    ucApply.rejectEvent(db, ev.id);

    const rows = ucApply.listEvents(db, appId);
    expect(rows.find((e) => e.id === ev.id)!.rejectedAt).toBeTruthy();
    expect(status()).toBe('sent');
    expect(pipeline(db).find((a) => a.id === appId)!.unconfirmedEvents).toBe(0);
  });

  it('已确认的事件驳回不了 —— 那是你亲手点过的事', () => {
    ucApply.addEvent(db, { applicationId: appId, type: 'interview' });
    const ev = ucApply.listEvents(db, appId).find((e) => e.type === 'interview')!;
    expect(ucApply.rejectEvent(db, ev.id)).toBe(false);
  });

  it('重复驳回同一条只生效一次', () => {
    applyEventProposals(db, proposeEvents(db, [mail]));
    const ev = ucApply.listEvents(db, appId).find((e) => !e.confirmed)!;
    expect(ucApply.rejectEvent(db, ev.id)).toBe(true);
    expect(ucApply.rejectEvent(db, ev.id)).toBe(false);
  });

  it('记录时间和发生时间是两栏', () => {
    ucApply.addEvent(db, { applicationId: appId, type: 'interview', occurredAt: '2026-09-05T00:00:00Z' });
    const ev = ucApply.listEvents(db, appId).find((e) => e.type === 'interview')!;
    expect(ev.occurredAt.startsWith('2026-09-05')).toBe(true);
    expect(ev.recordedAt).toBeTruthy();
  });
});
