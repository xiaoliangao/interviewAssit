import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  extraTech,
  openDb,
  rubricInfo,
  scaffold,
  targetRoles,
  ucApply,
  ucGuard,
  ucIngest,
  ucJobs,
  type Db,
} from '@assit/core';
import { recordApp } from './helpers.js';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-uc-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('上下文：没配 rubric 不该拦住任何事', () => {
  it('没有 rubric 时 extraTech / targetRoles 是空的，不抛', () => {
    expect(extraTech()).toEqual([]);
    expect(targetRoles()).toEqual([]);
  });

  it('rubricInfo 把加载失败变成一条消息，而不是吞掉', () => {
    // 吞掉的后果是所有岗位静默地没有分数，而界面看起来一切正常
    const r = rubricInfo();
    expect(r.version).toBeNull();
    expect(r.error).toBeTruthy();
  });

  it('配了 rubric 就读得到', () => {
    scaffold(false, ['rubric']);
    expect(extraTech()).toContain('go');
    expect(rubricInfo().error).toBeNull();
  });
});

describe('入库与打分走同一条路', () => {
  it('粘一份 JD 进来，再打分', () => {
    scaffold(false, ['rubric']);
    const r = ucIngest.pasteJob(db, {
      jdText: '岗位职责：后端开发。任职要求：熟练掌握 Go，熟悉 MySQL、Redis。base 杭州，双休。',
      company: '某某科技', title: '后端工程师', city: '杭州',
    });
    expect(r.jobId).toBeTruthy();
    const run = ucIngest.scoreAll(db, { force: true });
    expect(run.count).toBe(1);
    expect(run.scored[0]!.trace.components.core_stack!.score).toBeGreaterThan(0);
  });

  it('空 JD 被挡住 —— 一条没有正文的岗位进了池子只会占位置', () => {
    expect(() => ucIngest.pasteJob(db, { jdText: '   ' })).toThrow(/不能为空/);
  });
});

describe('忽略岗位时把当时的分数一起记下', () => {
  it('不传分数就自己去查最近一次的', () => {
    scaffold(false, ['rubric']);
    const { jobId } = ucIngest.pasteJob(db, {
      jdText: '任职要求：熟练掌握 Go 与 MySQL。base 杭州。', company: '某某科技', title: '后端',
    });
    ucIngest.scoreAll(db, { force: true });
    ucJobs.ignore(db, { jobId, reason: '外包' });
    const row = db.prepare('SELECT reason, score_at_ignore s FROM jobs_ignored WHERE job_id=?').get(jobId) as any;
    expect(row.reason).toBe('外包');
    // 事后再查是查不到的：那时 rubric 可能已经改过，分数也跟着变了
    expect(row.s).toBeGreaterThan(0);
  });

  it('不写原因就拒绝 —— 原因是 rubric-review 的输入', () => {
    expect(() => ucJobs.ignore(db, { jobId: 'x', reason: '  ' })).toThrow(/原因/);
  });
});

describe('投递事件：三条写入路共用一处', () => {
  function seedApplication(): string {
    const { postingId } = ucIngest.pasteJob(db, {
      jdText: '任职要求：熟练掌握 Go。', company: '某某科技', title: '后端工程师',
    });
    // confirmedByUser 必须显式传 —— 那是这个工具和「无人值守批量投递」的分界线
    return recordApp(db, {
      postingId, channel: 'email', resumePdf: Buffer.from('%PDF-1.4 fake'),
      confirmedByUser: true,
    }).id;
  }

  it('手动加的事件默认已确认，投递状态跟着变', () => {
    const id = seedApplication();
    ucApply.addEvent(db, { applicationId: id, type: 'interview', detail: '约了周三' });
    const st = db.prepare('SELECT status FROM applications WHERE id=?').get(id) as any;
    expect(st.status).toBe('interview');
    expect(ucApply.listEvents(db, id)[0]!.confirmed).toBe(true);
  });

  it('待确认的事件不改状态', () => {
    const id = seedApplication();
    ucApply.addEvent(db, { applicationId: id, type: 'replied', source: 'email', confirmed: false });
    expect((db.prepare('SELECT status FROM applications WHERE id=?').get(id) as any).status)
      .not.toBe('replied');
    // 但它要出现在时间线上 —— 藏起来等于替人做了决定
    expect(ucApply.listEvents(db, id).some((e) => e.type === 'replied' && !e.confirmed)).toBe(true);
  });

  it('确认之后状态才变', () => {
    const id = seedApplication();
    ucApply.addEvent(db, { applicationId: id, type: 'replied', source: 'email', confirmed: false });
    // 记一次投递本身就会写一条 sent 事件，所以要挑出那条待确认的
    const ev = ucApply.listEvents(db, id).find((e) => !e.confirmed)!;
    expect(ucApply.confirmEvent(db, ev.id).type).toBe('replied');
    expect((db.prepare('SELECT status FROM applications WHERE id=?').get(id) as any).status)
      .toBe('replied');
  });

  it('驳回只删得掉未确认的那条', () => {
    const id = seedApplication();
    ucApply.addEvent(db, { applicationId: id, type: 'replied', source: 'email', confirmed: false });
    ucApply.addEvent(db, { applicationId: id, type: 'interview' });
    const rows = ucApply.listEvents(db, id);
    const pending = rows.find((e) => !e.confirmed)!;
    const confirmed = rows.find((e) => e.confirmed)!;
    expect(ucApply.rejectEvent(db, pending.id)).toBe(true);
    // 已确认的不能被悄悄删掉 —— 那是你亲手点过的事
    expect(ucApply.rejectEvent(db, confirmed.id)).toBe(false);
  });

  it('不认识的事件类型直接拒绝', () => {
    const id = seedApplication();
    expect(() => ucApply.addEvent(db, { applicationId: id, type: 'kinda_replied' })).toThrow();
  });

  it('brief 找不到投递就报错，不返回半个对象', () => {
    expect(() => ucApply.brief(db, 'nope')).toThrow(/找不到投递/);
  });
});

describe('平台闸门的全景只有一处 SQL', () => {
  it('没有访问记录时是空的', () => {
    expect(ucGuard.board(db)).toEqual([]);
  });

  it('全局锁默认不混进平台清单', () => {
    // 两个壳以前各抄了一份这段 SQL，一份过滤了 `*` 一份没有 ——
    // 这就是重复迟早长歪的样子
    db.prepare("INSERT INTO platform_access_events (platform, stage) VALUES ('boss','list')").run();
    db.prepare("INSERT INTO platform_access_events (platform, stage) VALUES ('*','list')").run();
    expect(ucGuard.board(db).map((p) => p.platform)).toEqual(['boss']);
    expect(ucGuard.board(db, { includeGlobal: true }).map((p) => p.platform)).toEqual(['*', 'boss']);
  });
});

describe('桌面端的分层不许破', () => {
  it('渲染层不能从 preload 引值，只能引类型', () => {
    // preload 跑在 Node 侧（它 import 了 electron）。渲染层把它当值引进来，
    // bundle 里会拖进 `__dirname`，整页白屏 —— 而 TypeScript 一声不吭。
    // 这条踩过一次：JobPool 引了 preload 的 roleLabel。
    const dir = path.resolve('apps/desktop/src/renderer');
    const bad: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name)) {
          // 整条 import 语句一起看：`import type {` 常常换行，逐行判会误报
          const src = fs.readFileSync(p, 'utf8');
          const re = /import\s+(type\s+)?[^;]*?from\s+['"]([^'"]*preload[^'"]*)['"]/g;
          for (let m = re.exec(src); m; m = re.exec(src)) {
            if (!m[1]) bad.push(`${path.relative(dir, p)}: ${m[0].replace(/\s+/g, ' ')}`);
          }
        }
      }
    };
    walk(dir);
    expect(bad).toEqual([]);
  });
});
