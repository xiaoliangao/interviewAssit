import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Posting } from '@assit/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  attachProposal,
  forgetMailAccount,
  ingestPosting,
  mailStatus,
  openDb,
  proposeEvents,
  readMailAccount,
  saveMailAccount,
  scanMail,
  type Db,
} from '../packages/core/src/index.js';
import { recordApp, seedProfileFile } from './helpers.js';

/**
 * 邮箱账号与扫描（DESIGN §7.3 / plan S2.1）。
 *
 * 三条最该守住的：密码不落库、扫描失败不推进游标、正文不往上层传。
 */

let dir: string;
let db: Db;
let seq = 0;

interface FakeMail { uid: number; from: string; subject: string; body: string; date?: Date }

function fakeClient(mails: FakeMail[], log: string[] = []) {
  return () => ({
    connect: async () => { log.push('connect'); },
    logout: async () => { log.push('logout'); },
    getMailboxLock: async (p: string) => { log.push(`lock:${p}`); return { release: () => log.push('release') }; },
    search: async (q: any) => {
      log.push(`search:${q.since instanceof Date ? q.since.toISOString() : String(q.since)}`);
      return mails.map((m) => m.uid);
    },
    fetch: async function* (range: any, query: any) {
      const wanted = new Set(String(range.uid).split(',').map(Number));
      for (const m of mails) {
        if (!wanted.has(m.uid)) continue;
        yield {
          uid: m.uid,
          envelope: query.envelope
            ? { subject: m.subject, from: [{ address: m.from }], date: m.date ?? new Date('2026-09-14T03:00:00Z'), messageId: `<mid-${m.uid}>` }
            : undefined,
          source: query.source ? Buffer.from(`Subject: x\r\n\r\n${m.body}`) : undefined,
        };
      }
    },
  }) as any;
}

/** 投一份，并让 posting 带上公司域名，规则才匹配得上 */
function anApplication(host = 'acme.com'): string {
  const p = Posting.parse({
    platform: 'test',
    platform_job_id: `ma${seq++}`,
    company_name: 'Acme 科技',
    title: '后端工程师',
    city: '杭州',
    url: `https://jobs.${host}/p/1`,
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-mailacct-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('账号存连接设置，密码只进钥匙串', () => {
  it('库里那张表根本没有密码字段', () => {
    // 不是「我们记得不写」，是写不进去。data/ 会被备份、会同步到云盘
    const cols = (db.prepare('PRAGMA table_info(mail_accounts)').all() as { name: string }[])
      .map((c) => c.name);
    expect(cols).toContain('host');
    expect(cols.some((c) => /pass|pwd|secret|token/i.test(c))).toBe(false);
  });

  it('存下来的是主机、端口、邮箱名，没有别的', () => {
    saveMailAccount(db, { user: 'Me@QQ.com ', host: ' imap.qq.com ' });
    const a = readMailAccount(db)!;
    expect(a.user).toBe('me@qq.com');       // 统一小写，钥匙串按它查
    expect(a.host).toBe('imap.qq.com');
    expect(a.port).toBe(993);
    expect(a.mailbox).toBe('INBOX');
    expect(JSON.stringify(a)).not.toContain('password');
  });

  it('邮箱或主机没填完整就直接拒绝', () => {
    expect(() => saveMailAccount(db, { user: '我的邮箱', host: 'imap.qq.com' })).toThrow(/完整/);
    expect(() => saveMailAccount(db, { user: 'a@b.com', host: '  ' })).toThrow(/主机/);
    expect(readMailAccount(db)).toBeNull();
  });

  it('换账号时旧游标跟着清掉', () => {
    // 留着旧游标会让新账号从一个和它无关的时间点开始扫
    saveMailAccount(db, { user: 'a@x.com', host: 'imap.x.com' });
    db.prepare("UPDATE mail_accounts SET last_scan_at = '2026-01-01T00:00:00.000Z'").run();
    saveMailAccount(db, { user: 'b@y.com', host: 'imap.y.com' });
    const a = readMailAccount(db)!;
    expect(a.user).toBe('b@y.com');
    expect(a.lastScanAt).toBeNull();
    expect((db.prepare('SELECT COUNT(*) c FROM mail_accounts').get() as { c: number }).c).toBe(1);
  });

  it('状态里带上钥匙串可不可用 —— 不可用时界面要说清楚，而不是存个明文', () => {
    saveMailAccount(db, { user: 'a@x.com', host: 'imap.x.com' });
    const st = mailStatus(db);
    expect(st.account?.user).toBe('a@x.com');
    expect(typeof st.hasPassword).toBe('boolean');
    expect(['macos-security', 'libsecret', 'none']).toContain(st.keychain);
  });

  it('忘掉账号之后库里什么都不剩', () => {
    saveMailAccount(db, { user: 'a@x.com', host: 'imap.x.com' });
    expect(forgetMailAccount(db)).toBe(true);
    expect(readMailAccount(db)).toBeNull();
    expect(forgetMailAccount(db)).toBe(false);
  });
});

describe('扫一遍：写成待确认事件', () => {
  const MAILS: FakeMail[] = [
    { uid: 11, from: 'hr@acme.com', subject: '面试邀请：后端工程师', body: '周三下午两点' },
    { uid: 12, from: 'bank@icbc.com', subject: '您的账单已生成', body: '卡号 6222020202020202' },
    { uid: 13, from: 'mom@qq.com', subject: '周末回家吃饭吗', body: '记得带伞' },
  ];

  it('规则匹配上的写进去，且一律待确认', () => {
    const app = anApplication();
    saveMailAccount(db, { user: 'me@x.com', host: 'imap.x.com' });
    return scanMail(db, { password: 'pw', factory: fakeClient(MAILS) }).then((r) => {
      expect(r.seen).toBe(3);
      expect(r.kept).toBe(1);          // 只有 acme 那封过了白名单
      expect(r.written).toBe(1);
      const ev = db.prepare('SELECT * FROM application_events WHERE application_id = ?').get(app) as
        { event_type: string; source: string; confirmed_by_user: number };
      expect(ev.event_type).toBe('interview');
      expect(ev.source).toBe('email');
      // 邮件永远不能直接改投递状态
      expect(ev.confirmed_by_user).toBe(0);
    });
  });

  it('返回值里没有任何邮件正文 —— 它不可能出现在日志或界面上', async () => {
    anApplication();
    saveMailAccount(db, { user: 'me@x.com', host: 'imap.x.com' });
    const r = await scanMail(db, { password: 'pw', factory: fakeClient(MAILS) });
    const dump = JSON.stringify(r);
    expect(dump).not.toContain('周三下午两点');
    expect(dump).not.toContain('6222020202020202');
    expect(dump).not.toContain('记得带伞');
  });

  it('同一封信扫两遍只写一条', async () => {
    anApplication();
    saveMailAccount(db, { user: 'me@x.com', host: 'imap.x.com' });
    await scanMail(db, { password: 'pw', factory: fakeClient(MAILS) });
    const second = await scanMail(db, { password: 'pw', factory: fakeClient(MAILS) });
    expect(second.written).toBe(0);
    // 只数邮件来的 —— 记录投递时本身就会写一条 sent
    const n = db.prepare("SELECT COUNT(*) c FROM application_events WHERE source = 'email'")
      .get() as { c: number };
    expect(n.c).toBe(1);
  });
});

describe('游标', () => {
  it('第一次按天数往回看，之后从游标往回退一小时', async () => {
    anApplication();
    saveMailAccount(db, { user: 'me@x.com', host: 'imap.x.com' });
    const log: string[] = [];
    const now = new Date('2026-09-15T12:00:00.000Z');

    await scanMail(db, { password: 'pw', factory: fakeClient([], log), now, days: 7 });
    expect(log.find((l) => l.startsWith('search:'))).toBe('search:2026-09-08T12:00:00.000Z');

    const after = new Date('2026-09-16T12:00:00.000Z');
    log.length = 0;
    await scanMail(db, { password: 'pw', factory: fakeClient([], log), now: after });
    // 上一次扫到 09-15 12:00，这次从 11:00 开始 —— 重叠一小时，
    // 免得上次扫描进行当中到的信被跳过。重叠不会重复写，message-id 去重
    expect(log.find((l) => l.startsWith('search:'))).toBe('search:2026-09-15T11:00:00.000Z');
  });

  it('扫描失败不推进游标，并把错误留在账号上', async () => {
    // 推进了等于把这一段时间的信悄悄跳过去，而下次一切正常 ——
    // 你永远不会知道漏了什么
    saveMailAccount(db, { user: 'me@x.com', host: 'imap.x.com' });
    const boom = () => ({
      connect: async () => undefined,
      logout: async () => undefined,
      getMailboxLock: async () => ({ release: () => undefined }),
      search: async () => { throw new Error('连接被重置'); },
      fetch: async function* () { /* 到不了 */ },
    }) as any;

    await expect(scanMail(db, { password: 'pw', factory: boom })).rejects.toThrow('连接被重置');
    const a = readMailAccount(db)!;
    expect(a.lastScanAt).toBeNull();
    expect(a.lastError).toContain('连接被重置');
  });

  it('成功之后错误被清掉', async () => {
    saveMailAccount(db, { user: 'me@x.com', host: 'imap.x.com' });
    db.prepare("UPDATE mail_accounts SET last_error = '上次炸了'").run();
    await scanMail(db, { password: 'pw', factory: fakeClient([]) });
    expect(readMailAccount(db)!.lastError).toBeNull();
  });

  it('没配账号时说清去哪配，而不是报一个连接错误', async () => {
    await expect(scanMail(db, { password: 'pw', factory: fakeClient([]) })).rejects.toThrow(/还没配邮箱/);
  });
});

describe('匹配不上的交给人，不猜一条挂上去', () => {
  it('规则判得出类型但没有对应投递时，列进 unmatched', async () => {
    // 常见两种：HR 用个人邮箱发信，或者岗位是粘贴入库的、posting 没有 url
    anApplication('acme.com');
    saveMailAccount(db, { user: 'me@x.com', host: 'imap.x.com' });
    const r = await scanMail(db, {
      password: 'pw',
      factory: fakeClient([{ uid: 21, from: 'zhang@gmail.com', subject: '面试通知：下周三', body: 'x' }]),
    });
    expect(r.written).toBe(0);
    expect(r.unmatched.length).toBe(1);
    expect(r.unmatched[0]!.eventType).toBe('interview');
    expect(r.unmatched[0]!.blocked).toContain('没有匹配到投递');
  });

  it('人工挂上去之后仍然是待确认', () => {
    // 手动选的是「这封信属于哪条投递」，不是「这件事真的发生了」
    const app = anApplication();
    const [p] = proposeEvents(db, [
      { messageId: '<m-9>', from: 'zhang@gmail.com', subject: '面试通知：下周三', date: '2026-09-14T03:00:00.000Z' },
    ]);
    expect(attachProposal(db, p!, app)).toBe(true);
    const ev = db.prepare('SELECT * FROM application_events WHERE evidence_ref = ?').get('<m-9>') as
      { confirmed_by_user: number; source: string; detail: string };
    expect(ev.confirmed_by_user).toBe(0);
    expect(ev.source).toBe('email');
    expect(ev.detail).toContain('手动挂');
  });

  it('同一封信挂两次只写一条', () => {
    const app = anApplication();
    const [p] = proposeEvents(db, [
      { messageId: '<m-9>', from: 'zhang@gmail.com', subject: '面试通知：下周三', date: '2026-09-14T03:00:00.000Z' },
    ]);
    expect(attachProposal(db, p!, app)).toBe(true);
    expect(attachProposal(db, p!, app)).toBe(false);
    const n = db.prepare("SELECT COUNT(*) c FROM application_events WHERE source = 'email'")
      .get() as { c: number };
    expect(n.c).toBe(1);
  });
});
