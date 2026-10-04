import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Posting } from '@assit/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AmbiguousTime,
  ScheduleConflict,
  cancelSchedule,
  getSchedule,
  ingestPosting,
  openDb,
  reschedule,
  scheduleHistory,
  scheduleIcsEvent,
  scheduleInterview,
  schedulesFor,
  toIcs,
  upcoming,
  type Db,
} from '../packages/core/src/index.js';
import { recordApp, seedProfileFile } from './helpers.js';

/**
 * 面试排期（DESIGN §7.4 / plan S2.2）。
 *
 * 在这之前「什么时候面」在库里没有位置：CLI 那条 calendar 命令要你手输
 * 时间、当场吐一份 .ics 就完事，系统再也不知道它存在过。
 *
 * 这一层最该守住三条：含糊的时间不入库、同一场永远是同一个 UID、
 * 导出的 .ics 不把主张内容带到日历云上。
 */

let dir: string;
let db: Db;
let seq = 0;

const NOW = new Date('2026-09-15T02:00:00Z');

function anApplication(): string {
  const p = Posting.parse({
    platform: 'test',
    platform_job_id: `s${seq++}`,
    company_name: '某某科技',
    title: '后端工程师',
    city: '杭州',
    jd_text: '任职要求：精通 Go。',
    collected_by: 'test@1',
    collected_at: new Date().toISOString(),
  });
  const r = ingestPosting(db, p);
  return recordApp(db, {
    postingId: r.postingId, channel: '官网',
    resumePdf: Buffer.from('%PDF-1.4 x'), confirmedByUser: true,
  }).id;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-sch-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('含糊的时间不入库', () => {
  it('缺时区的时间被拦下来，并说清要什么', () => {
    // 一场记错时间的面试比没记更糟：你会照着它准备，然后错过真的那一场
    const app = anApplication();
    expect(() => scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-10-08T14:00' }))
      .toThrow(AmbiguousTime);
    try {
      scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-10-08T14:00' });
    } catch (e) {
      expect((e as Error).message).toContain('+08:00');
    }
  });

  it('缺年份、只有日期、写成大白话，全部拦掉', () => {
    const app = anApplication();
    for (const bad of ['10-08T14:00+08:00', '2026-10-08', '下周三下午', '']) {
      expect(() => scheduleInterview(db, { applicationId: app, round: '一面', startAt: bad }))
        .toThrow(AmbiguousTime);
    }
    expect((db.prepare('SELECT COUNT(*) c FROM interview_schedules').get() as { c: number }).c).toBe(0);
  });

  it('带偏移的完整时间收下，并换算成绝对时刻', () => {
    const app = anApplication();
    const s = scheduleInterview(db, { applicationId: app, round: '二面', startAt: '2026-10-08T14:00:00+08:00' });
    expect(s.startAt).toBe('2026-10-08T06:00:00.000Z');
    expect(s.round).toBe('二面');
    expect(s.company).toBe('某某科技');
  });
});

describe('同一场永远是同一个 UID', () => {
  it('改期换时间、UID 不变、SEQUENCE 加一', () => {
    // 换 UID 的后果是日历里多出一条、旧的还在原地，
    // 而你不会想在面试当天看到两个时间
    const app = anApplication();
    const a = scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-10-08T14:00:00+08:00' });
    const b = reschedule(db, a.id, '2026-10-10T10:00:00+08:00', '对方临时有事');

    expect(b.icsUid).toBe(a.icsUid);
    expect(b.icsSequence).toBe(a.icsSequence + 1);
    expect(b.startAt).toBe('2026-10-10T02:00:00.000Z');
    expect((db.prepare('SELECT COUNT(*) c FROM interview_schedules').get() as { c: number }).c).toBe(1);
  });

  it('改期留痕：原来几点、改到几点、为什么', () => {
    const app = anApplication();
    const a = scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-10-08T14:00:00+08:00' });
    reschedule(db, a.id, '2026-10-10T10:00:00+08:00', '对方临时有事');
    const h = scheduleHistory(db, a.id);
    expect(h.map((x) => x.kind)).toEqual(['created', 'moved']);
    expect(h[1]!.fromStart).toBe('2026-10-08T06:00:00.000Z');
    expect(h[1]!.reason).toBe('对方临时有事');
  });

  it('改成同一个时间是空操作，不白加一次 SEQUENCE', () => {
    const app = anApplication();
    const a = scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-10-08T14:00:00+08:00' });
    const b = reschedule(db, a.id, '2026-10-08T14:00:00+08:00');
    expect(b.icsSequence).toBe(a.icsSequence);
    expect(scheduleHistory(db, a.id).length).toBe(1);
  });

  it('取消之后不能再改期 —— 要重新面就排新的一场', () => {
    const app = anApplication();
    const a = scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-10-08T14:00:00+08:00' });
    cancelSchedule(db, a.id, '岗位关了');
    expect(() => reschedule(db, a.id, '2026-10-10T10:00:00+08:00')).toThrow(ScheduleConflict);
  });

  it('取消的行留着并标出来 ——「取消过」和「从来没有」不是一回事', () => {
    const app = anApplication();
    const a = scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-10-08T14:00:00+08:00' });
    const c = cancelSchedule(db, a.id, '岗位关了');
    expect(c.status).toBe('cancelled');
    expect(getSchedule(db, a.id)).toBeTruthy();
    expect(schedulesFor(db, app).length).toBe(1);
  });
});

describe('同一封邮件重放不重复排期', () => {
  it('同一条事件只排出一场，重复调用返回原来那一场', () => {
    // 这条由数据库的唯一索引拦着，不靠调用方自觉
    const app = anApplication();
    const evId = 4242;
    db.prepare(
      `INSERT INTO application_events (id, application_id, event_type, source, confirmed_by_user, occurred_at)
       VALUES (?,?,'interview','email',1,?)`,
    ).run(evId, app, '2026-10-01T00:00:00.000Z');

    const a = scheduleInterview(db, {
      applicationId: app, round: '一面', startAt: '2026-10-08T14:00:00+08:00', sourceEventId: evId,
    });
    const b = scheduleInterview(db, {
      applicationId: app, round: '一面', startAt: '2026-10-08T14:00:00+08:00', sourceEventId: evId,
    });
    expect(b.id).toBe(a.id);
    expect((db.prepare('SELECT COUNT(*) c FROM interview_schedules').get() as { c: number }).c).toBe(1);
  });
});

describe('今日读得到接下来要面的', () => {
  it('按时间排，取消的不出现', () => {
    const app = anApplication();
    scheduleInterview(db, { applicationId: app, round: '二面', startAt: '2026-09-20T10:00:00+08:00' });
    const first = scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-09-16T10:00:00+08:00' });
    const gone = scheduleInterview(db, { applicationId: app, round: '三面', startAt: '2026-09-18T10:00:00+08:00' });
    cancelSchedule(db, gone.id);

    const up = upcoming(db, { now: NOW });
    expect(up.map((s) => s.round)).toEqual(['一面', '二面']);
    expect(up[0]!.id).toBe(first.id);
  });

  it('已经开始但还没结束的那一场仍然算「接下来」', () => {
    // 面试进行到一半时今日页把它撤掉，是最不该发生的时刻
    const app = anApplication();
    scheduleInterview(db, {
      applicationId: app, round: '一面',
      startAt: '2026-09-15T09:30:00+08:00', durationMin: 60,   // 01:30Z 开始，02:30Z 结束
    });
    expect(upcoming(db, { now: NOW }).length).toBe(1);   // NOW = 02:00Z，进行中
    expect(upcoming(db, { now: new Date('2026-09-15T03:00:00Z') }).length).toBe(0);
  });

  it('太远的不算今日的事', () => {
    const app = anApplication();
    scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-12-01T10:00:00+08:00' });
    expect(upcoming(db, { now: NOW, days: 14 }).length).toBe(0);
    expect(upcoming(db, { now: NOW, days: 120 }).length).toBe(1);
  });
});

describe('.ics 是导出物，不把私密内容带到日历云上', () => {
  it('description 只写数量，不写主张 id', () => {
    // 主张 id 看着无害，直到某一条叫 claim-inventory-oversell-fix ——
    // 那是你项目的名字，而 .ics 会同步到 iCloud / Google（§7.4）
    const app = anApplication();
    const a = scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-10-08T14:00:00+08:00' });
    const ev = scheduleIcsEvent(db, a.id);
    ev.claimIds = ['claim-inventory-oversell-fix', 'claim-secret-project'];
    const ics = toIcs([ev]);

    expect(ics).not.toContain('claim-inventory-oversell-fix');
    expect(ics).not.toContain('claim-secret-project');
    expect(ics).toContain('2 条经历要点');
  });

  it('UID 和 SEQUENCE 从库里来，改期之后导出的是同一场', () => {
    const app = anApplication();
    const a = scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-10-08T14:00:00+08:00' });
    expect(toIcs([scheduleIcsEvent(db, a.id)])).toContain('SEQUENCE:0');

    reschedule(db, a.id, '2026-10-10T10:00:00+08:00');
    const after = toIcs([scheduleIcsEvent(db, a.id)]);
    expect(after).toContain(`UID:${a.icsUid}`);
    expect(after).toContain('SEQUENCE:1');
  });

  it('取消明确标出来，而不是从文件里删掉', () => {
    // 删掉的话再导入一次，日历里那条原封不动还在
    const app = anApplication();
    const a = scheduleInterview(db, { applicationId: app, round: '一面', startAt: '2026-10-08T14:00:00+08:00' });
    cancelSchedule(db, a.id);
    const ics = toIcs([scheduleIcsEvent(db, a.id)]);
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).toContain(`UID:${a.icsUid}`);
    // 已取消的不该再提醒你去复习
    expect(ics).not.toContain('BEGIN:VALARM');
  });

  it('标题写清是哪家、哪个岗位、哪一轮', () => {
    const app = anApplication();
    const a = scheduleInterview(db, { applicationId: app, round: 'HR 面', startAt: '2026-10-08T14:00:00+08:00' });
    expect(toIcs([scheduleIcsEvent(db, a.id)])).toContain('某某科技 · 后端工程师 · HR 面');
  });
});
