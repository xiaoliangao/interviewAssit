import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_BUDGET,
  FirstRunNotReviewed,
  GLOBAL,
  GuardBlocked,
  blessFirstRun,
  clearLock,
  firstRunState,
  revokeFirstRun,
  effectiveLock,
  guardStatus,
  lockState,
  openDb,
  record,
  reserve,
  trip,
  usedToday,
  type Db,
} from '@assit/core';

let dir: string;
let db: Db;

/**
 * 直接盖上「首轮已放行」这个戳。
 *
 * 走 blessFirstRun() 需要先真跑一次，那会往 platform_access_events 里留一笔，
 * 把下面那些「今天用了几页」的断言全带偏一格。下面这些测的是预算和风控锁，
 * 不是首轮闸门 —— 所以这里直接构造状态，而不是绕路把它跑出来。
 */
function blessed(platform: string): void {
  db.prepare(
    `INSERT INTO platform_safety_state (platform, first_run_cleared_at) VALUES (?, datetime('now'))
     ON CONFLICT(platform) DO UPDATE SET first_run_cleared_at = datetime('now')`,
  ).run(platform);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-guard-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  blessed('boss');
  blessed('51job');
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const small = { dailyPages: 3, perStage: { list: 2 } };

describe('预算：记账在开页之前', () => {
  it('每次 reserve 都立刻记一笔 —— 崩在半路的那次也算用过了', () => {
    reserve(db, 'boss', { stage: 'list', budget: small });
    expect(usedToday(db, 'boss')).toBe(1);
    // 模拟这一页崩了：没有 record，但账已经记上
    reserve(db, 'boss', { stage: 'list', budget: small });
    expect(usedToday(db, 'boss')).toBe(2);
  });

  it('「崩溃 → 重试」不能绕开预算', () => {
    reserve(db, 'boss', { stage: 'list', budget: small });
    reserve(db, 'boss', { stage: 'list', budget: small });
    expect(() => reserve(db, 'boss', { stage: 'list', budget: small })).toThrow(GuardBlocked);
  });

  it('stage 预算和总预算各管各的', () => {
    reserve(db, 'boss', { stage: 'list', budget: small });
    reserve(db, 'boss', { stage: 'list', budget: small });
    // list 满了，但 detail 还能开
    expect(() => reserve(db, 'boss', { stage: 'list', budget: small })).toThrow(/list/);
    expect(() => reserve(db, 'boss', { stage: 'detail', budget: small })).not.toThrow();
    // 总量到 3 了
    expect(() => reserve(db, 'boss', { stage: 'detail', budget: small })).toThrow(/上限 3/);
  });

  it('平台之间预算独立', () => {
    reserve(db, 'boss', { budget: small });
    reserve(db, 'boss', { budget: small });
    reserve(db, 'boss', { budget: small });
    expect(() => reserve(db, 'boss', { budget: small })).toThrow(GuardBlocked);
    expect(() => reserve(db, '51job', { budget: small })).not.toThrow();
  });

  it('默认预算刻意定得低 —— 超过这个量说明用法跑偏了', () => {
    expect(DEFAULT_BUDGET.dailyPages).toBeLessThanOrEqual(200);
  });
});

describe('风控锁', () => {
  it('命中即锁，且默认没有自动解锁时间', () => {
    const st = trip(db, 'boss', 'code_37', '响应 code=37');
    expect(st.locked).toBe(true);
    expect(st.unlockAfter).toBeNull();
    expect(() => reserve(db, 'boss')).toThrow(/boss 采集已暂停/);
  });

  it('锁是按平台的 —— BOSS 被限流说明不了 51job 的任何事', () => {
    trip(db, 'boss', 'rate_limited', '太频繁');
    expect(() => reserve(db, 'boss')).toThrow(GuardBlocked);
    expect(() => reserve(db, '51job')).not.toThrow();
  });

  it('但信号跨平台时可以全局锁', () => {
    trip(db, 'boss', 'captcha', '整个网络被标记了', { global: true });
    expect(() => reserve(db, '51job')).toThrow(/全部平台的采集已暂停/);
    expect(lockState(db, 'boss').locked).toBe(false); // 平台自己那行没动
    expect(effectiveLock(db, '51job')?.platform).toBe(GLOBAL);
  });

  it('解锁要人来做，而 hits 不清零 —— 被风控过几次是要能查的', () => {
    trip(db, 'boss', 'code_37', 'a');
    clearLock(db, 'boss');
    expect(lockState(db, 'boss').locked).toBe(false);
    expect(lockState(db, 'boss').hits).toBe(1);
    trip(db, 'boss', 'captcha', 'b');
    expect(lockState(db, 'boss').hits).toBe(2);
  });

  it('设了 unlock_after 且已过期就放行，但记录仍在', () => {
    trip(db, 'boss', 'rate_limited', '短时限流', { unlockAfter: '2000-01-01T00:00:00.000Z' });
    const st = lockState(db, 'boss');
    expect(st.locked).toBe(false);
    expect(st.hits).toBe(1);
    expect(() => reserve(db, 'boss')).not.toThrow();
  });

  it('上锁会在最近一条访问记录上留下原因', () => {
    reserve(db, 'boss', { stage: 'list' });
    trip(db, 'boss', 'code_37', '环境存在异常');
    const row = db
      .prepare('SELECT outcome, detail FROM platform_access_events ORDER BY id DESC LIMIT 1')
      .get() as { outcome: string; detail: string };
    expect(row.outcome).toBe('blocked');
    expect(row.detail).toContain('code_37');
  });
});

describe('状态展示', () => {
  it('把今天用了多少、各 stage 用了多少一起给出来', () => {
    reserve(db, 'boss', { stage: 'list' });
    reserve(db, 'boss', { stage: 'detail' });
    record(db, 'boss', 'ok');
    const s = guardStatus(db, 'boss');
    expect(s.usedToday).toBe(2);
    expect(s.byStage.find((x) => x.stage === 'list')?.used).toBe(1);
    expect(s.byStage.find((x) => x.stage === 'detail')?.used).toBe(1);
    expect(s.locked).toBe(false);
  });
});


describe('首轮闸门', () => {
  // 这一组要的是没被放行过的平台，所以用一个 beforeEach 没碰过的名字。
  const P = 'newsite';

  it('新平台默认在闸门里，第一页放行', () => {
    expect(firstRunState(db, P).pending).toBe(true);
    expect(() => reserve(db, P, { stage: 'list' })).not.toThrow();
  });

  it('第二页就被拦下，而且说的不是「预算用完了」', () => {
    reserve(db, P, { stage: 'list' });
    try {
      reserve(db, P, { stage: 'list' });
      throw new Error('应该被拦下');
    } catch (e) {
      expect(e).toBeInstanceOf(GuardBlocked);
      expect((e as GuardBlocked).kind).toBe('first_run');
      // 「达到上限」你会想明天再来；「首轮没放行」你要做的是去看那一条
      expect((e as GuardBlocked).message).toMatch(/首次采集待确认/);
      expect((e as GuardBlocked).message).not.toMatch(/上限/);
    }
  });

  it('详情页单算：列表 1 页之外还能开 1 页详情，第二页详情照样拦下；不写 stage 的按列表算', () => {
    reserve(db, P, { stage: 'list' });
    expect(() => reserve(db, P, { stage: 'detail' })).not.toThrow();
    expect(() => reserve(db, P, { stage: 'detail' })).toThrow(/首次采集待确认/);
    expect(() => reserve(db, P)).toThrow(/首次采集待确认/);
    expect(firstRunState(db, P).attempts).toBe(2);
  });

  it('跑成功也不会自动放行 —— 那样它就只是个计数器', () => {
    reserve(db, P, { stage: 'list' });
    record(db, P, 'ok', '1 条');
    expect(firstRunState(db, P).pending).toBe(true);
    expect(() => reserve(db, P)).toThrow(GuardBlocked);
  });

  it('没跑过就放行会被拒 —— 没有东西可复核', () => {
    expect(() => blessFirstRun(db, P)).toThrow(FirstRunNotReviewed);
  });

  it('人工放行之后按正常预算走', () => {
    reserve(db, P, { stage: 'list' });
    blessFirstRun(db, P, '看过了，是深圳的后端岗，对的');
    const st = firstRunState(db, P);
    expect(st.pending).toBe(false);
    expect(st.clearedNote).toContain('深圳');
    expect(() => reserve(db, P)).not.toThrow();
    expect(() => reserve(db, P)).not.toThrow();
  });

  it('可以退回首轮 —— 换账号换机器都值得重来一次', () => {
    reserve(db, P);
    blessFirstRun(db, P);
    revokeFirstRun(db, P);
    expect(firstRunState(db, P).pending).toBe(true);
    // 已经跑过一次了，所以退回之后立刻就是「等你去看」
    expect(() => reserve(db, P)).toThrow(/首次采集待确认/);
  });

  it('是按平台的：放行 BOSS 不等于放行 51job', () => {
    reserve(db, P);
    blessFirstRun(db, P);
    expect(firstRunState(db, 'another').pending).toBe(true);
  });

  it('全局那一条不走首轮闸门 —— 它不是一个你会去「看一眼」的平台', () => {
    expect(() => reserve(db, GLOBAL)).not.toThrow();
    expect(() => reserve(db, GLOBAL)).not.toThrow();
  });

  it('闸门状态出现在 guardStatus 里', () => {
    reserve(db, P);
    expect(guardStatus(db, P).firstRun.pending).toBe(true);
    expect(guardStatus(db, P).firstRun.attempts).toBe(1);
  });
});
