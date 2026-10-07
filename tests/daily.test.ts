import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BadMarkdown,
  NoKbPages,
  NothingToDigest,
  PrivacyBlocked,
  acceptKbQuiz,
  addQuestion,
  dailySet,
  ensureKb,
  importMarkdownLlm,
  kbPaths,
  openDb,
  parseMarkdownWithModel,
  practiceQueue,
  proposeDigest,
  proposeKbQuiz,
  recordAttempt,
  saveDigest,
  syncKb,
  todayLocal,
  type Db,
  type Provider,
} from '@assit/core';
import type { Visibility } from '@assit/contract';

/**
 * 每日练习守门（DESIGN §9.7）。
 *
 *   - 组卷顺序：到期的复习 → 上次没答上的 → 没练过的；同一天打开是同一组；不够就说差几道，不拿练稳的凑
 *   - 从知识库出的题必须指回一页存在的页面，依据必须是那一页的原文；收题时再核一遍
 *   - 当日小结提到的页面必须存在；小结只给人看，存下才写
 *   - 让模型认 Markdown 里的题：依据不是原文的整条丢，答案不是原文的扔掉答案
 */

let dir: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-daily-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

function scripted(text: string, max: Visibility = 'private') {
  const calls: { prompt: string }[] = [];
  const provider: Provider = {
    spec: { id: 'api:mine', kind: 'api', max_visibility: max, model: 'm' },
    isAvailable: () => true,
    async complete(req) {
      calls.push({ prompt: req.prompt });
      return { text };
    },
  };
  const r = { provider: 'api:mine', fallback: [] };
  return {
    opts: { registry: new Map([['api:mine', provider]]), routes: { kb_quiz: r, practice_digest: r, md_extract: r }, availability: () => true },
    calls,
  };
}

function q(content: string, kind: 'concept' | 'algorithm' = 'concept', over: Record<string, unknown> = {}): string {
  return addQuestion(db, { content, kind, sourceType: 'manual', sourceRef: 'test', ...over }).id;
}

function page(slug: string, title: string, category: string, body: string, vis: Visibility = 'private'): void {
  ensureKb();
  fs.writeFileSync(
    path.join(kbPaths.wiki, `${slug}.md`),
    `---\ntitle: ${title}\ncategory: ${category}\nvisibility: ${vis}\n---\n${body}\n`,
  );
}

const NOON = new Date(2026, 9, 4, 12, 0, 0);

describe('组卷', () => {
  it('到期的复习先上，然后是上次没答上的，然后是没练过的', () => {
    const fresh = q('没练过的这题是什么？');
    const dueQ = q('到期复习的这题是什么？');
    const weakQ = q('上次没答上的这题是什么？');
    // dueQ：练过、排期到了
    db.prepare("UPDATE reviews SET repetitions = 2, last_grade = 4, next_review_at = '2026-10-01T00:00:00.000Z' WHERE question_id = ?").run(dueQ);
    // weakQ：上次没答上，排期在明天
    db.prepare("UPDATE reviews SET repetitions = 0, last_grade = 2, next_review_at = '2026-10-05T00:00:00.000Z' WHERE question_id = ?").run(weakQ);
    const s = dailySet(db, { now: NOON });
    expect(s.items.map((i) => [i.questionId, i.reason])).toEqual([[dueQ, 'due'], [weakQ, 'weak'], [fresh, 'fresh']]);
    expect(s.short).toEqual({ concept: 2, algorithm: 2 });
  });

  it('不拿练稳的题凑数：没到期、上次答得好的不进来', () => {
    const solid = q('练稳了的这题是什么？');
    db.prepare("UPDATE reviews SET repetitions = 3, last_grade = 5, next_review_at = '2026-11-01T00:00:00.000Z' WHERE question_id = ?").run(solid);
    const s = dailySet(db, { now: NOON });
    expect(s.items).toEqual([]);
    expect(s.short.concept).toBe(5);
  });

  it('同一天打开是同一组；只在不够数时往后补，不换掉已有的', () => {
    const a = q('第一道题是什么？');
    const s1 = dailySet(db, { now: NOON });
    expect(s1.items.map((i) => i.questionId)).toEqual([a]);
    const b = q('后来录的第二道题是什么？');
    const s2 = dailySet(db, { now: new Date(2026, 9, 4, 18, 0, 0) });
    expect(s2.items.map((i) => i.questionId)).toEqual([a, b]);
    // 换一天就是新的一组
    expect(dailySet(db, { now: new Date(2026, 9, 5, 9, 0, 0) }).day).toBe('2026-10-05');
  });

  it('练过的打勾；练习队列按这一组的顺序出题，八股算法混在一起', () => {
    const c = q('八股这题是什么？');
    const a = q('两数之和怎么做？', 'algorithm');
    const s = dailySet(db, { now: NOON });
    expect(practiceQueue(db, { kind: 'concept', ids: s.items.map((i) => i.questionId) }, NOON).map((x) => x.id)).toEqual([c, a]);
    recordAttempt(db, { questionId: a, grade: 4 }, NOON);
    const after = dailySet(db, { now: NOON });
    expect(after.done).toBe(1);
    expect(after.items.find((i) => i.questionId === a)).toMatchObject({ done: true, grade: 4 });
  });
});

describe('从知识库出题', () => {
  const BODY = '# TCP 三次握手\n\n三次握手是为了防止已失效的连接请求报文突然又传到服务端。\n第三次握手可以携带数据。';

  it('每道题必须指回一页交给它的页面、依据必须是那一页的原文；对不上的丢掉', async () => {
    page('tcp', 'TCP 三次握手', '计算机网络', BODY);
    const { opts } = scripted(JSON.stringify({
      questions: [
        { page: 'tcp', question: '为什么 TCP 建立连接要三次握手？', quote: '防止已失效的连接请求报文突然又传到服务端' },
        { page: 'nope', question: '这一页根本不存在吧？', quote: '第三次握手可以携带数据' },
        { page: 'tcp', question: '四次挥手为什么要等 2MSL？', quote: 'TIME_WAIT 要等 2MSL' },
      ],
    }));
    const r = await proposeKbQuiz(db, { kind: 'concept', count: 5 }, opts);
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]).toMatchObject({ page: 'tcp', pageTitle: 'TCP 三次握手', kind: 'concept' });
    expect(r.dropped.map((d) => d.reason)).toEqual([
      expect.stringContaining('不在给它的页面里'),
      expect.stringContaining('依据对不上页面原文'),
    ]);
    // 产出是提案：题库里还什么都没有
    expect(db.prepare('SELECT COUNT(*) n FROM questions').get()).toEqual({ n: 0 });
  });

  it('收题时再核一遍：伪造的页面、改过的依据都收不进来；收进来的挂着页面、进今天这一组', () => {
    page('tcp', 'TCP 三次握手', '计算机网络', BODY);
    syncKb(db);
    const r = acceptKbQuiz(db, {
      day: todayLocal(),
      items: [
        { page: 'tcp', question: '为什么要三次握手？', quote: '防止已失效的连接请求报文突然又传到服务端', kind: 'concept' },
        { page: 'ghost', question: '伪造页面的题？', quote: '防止已失效的连接请求报文', kind: 'concept' },
        { page: 'tcp', question: '依据被改过的题？', quote: '握手是为了提升吞吐量', kind: 'concept' },
      ],
    });
    expect(r).toMatchObject({ added: 1, rejected: 2 });
    const row = db.prepare('SELECT topic, kb_page, source_type, credibility, answer_standard FROM questions').get() as any;
    expect(row).toMatchObject({ topic: '计算机网络', kb_page: 'tcp', source_type: 'manual', credibility: 'unverified' });
    // 参考答案是页面原文那一句，不是模型写的「标准答案」
    expect(row.answer_standard).toContain('防止已失效的连接请求报文突然又传到服务端');
    expect(fs.existsSync(path.join(kbPaths.wiki, `${row.kb_page}.md`))).toBe(true);
    expect(dailySet(db).items.map((i) => i.reason)).toEqual(['kb_new']);
  });

  it('算法题只从算法类页面出；没有就说清楚缺什么', async () => {
    page('tcp', 'TCP 三次握手', '计算机网络', BODY);
    syncKb(db);
    await expect(proposeKbQuiz(db, { kind: 'algorithm', count: 2 }, scripted('{}').opts)).rejects.toBeInstanceOf(NoKbPages);
  });

  it('页面是 private 的，只配了 public 接入点 → PrivacyBlocked，不降级', async () => {
    page('tcp', 'TCP 三次握手', '计算机网络', BODY);
    await expect(proposeKbQuiz(db, { kind: 'concept', count: 2 }, scripted('{}', 'public').opts)).rejects.toBeInstanceOf(PrivacyBlocked);
  });

  it('面经里真被问过的题面作为方向提示交给模型，敏感级至少 private', async () => {
    page('tcp', 'TCP 三次握手', '计算机网络', BODY, 'public');
    db.prepare("INSERT INTO interview_sessions (id, kind, label, started_at) VALUES ('s1','real','某厂一面','2026-10-01')").run();
    db.prepare("INSERT INTO interview_turns (id, session_id, seq, question) VALUES ('t1','s1',1,'TCP 握手能不能两次？')").run();
    const { opts, calls } = scripted(JSON.stringify({ questions: [] }));
    const r = await proposeKbQuiz(db, { kind: 'concept', count: 2 }, opts);
    expect(calls[0]!.prompt).toContain('TCP 握手能不能两次？');
    expect(r.visibility).toBe('private');
  });
});

describe('当日小结', () => {
  it('没练过就没有可总结的', async () => {
    await expect(proposeDigest(db, todayLocal(), scripted('{}').opts)).rejects.toBeInstanceOf(NothingToDigest);
  });

  it('提到的页面必须存在；小结不存不写，存下才写进 log.md 和库里', async () => {
    page('tcp', 'TCP 三次握手', '计算机网络', '三次握手。');
    syncKb(db);
    const id = q('为什么三次握手？', 'concept', { kbPage: 'tcp' });
    recordAttempt(db, { questionId: id, grade: 2, note: '说不清失效请求' });
    const { opts, calls } = scripted(JSON.stringify({
      summary: '握手讲不清。',
      weak: [{ topic: '计算机网络', why: '失效请求说不清', page: 'tcp' }, { topic: '编的', why: 'x', page: 'made-up' }],
      next: ['重读握手那一页'],
    }));
    const logBefore = fs.readFileSync(kbPaths.log, 'utf8');
    const d = await proposeDigest(db, todayLocal(), opts);
    expect(calls[0]!.prompt).toContain('卡点：说不清失效请求');
    expect(d.weak.map((w) => w.page)).toEqual(['tcp', null]);
    expect(fs.readFileSync(kbPaths.log, 'utf8')).toBe(logBefore);
    expect(dailySet(db).digest).toBeNull();

    saveDigest(db, d);
    expect(fs.readFileSync(kbPaths.log, 'utf8')).toMatch(/^## \[\d{4}-\d{2}-\d{2}\] practice \| 今日练习小结（1 道）$/m);
    expect(dailySet(db).digest?.summary).toBe('握手讲不清。');
    // 小结不改排期
    expect(db.prepare('SELECT COUNT(*) n FROM practice_attempts').get()).toEqual({ n: 1 });
  });

  it('日志是新的写在最上面的：小结那条插在最上面，不追加到末尾', async () => {
    page('tcp', 'TCP 三次握手', '计算机网络', '三次握手。');
    syncKb(db);
    const id = q('为什么三次握手？', 'concept', { kbPage: 'tcp' });
    recordAttempt(db, { questionId: id, grade: 2, note: '说不清失效请求' });
    const { opts } = scripted(JSON.stringify({ summary: '握手讲不清。', weak: [], next: ['重读握手那一页'] }));
    fs.writeFileSync(kbPaths.log, '# Log\n\n新的在最上面。\n\n## [2020-03-01] note | 新\n\n## [2020-01-01] note | 旧\n\n');
    saveDigest(db, await proposeDigest(db, todayLocal(), opts));
    const heads = fs.readFileSync(kbPaths.log, 'utf8').split('\n').filter((l) => l.startsWith('## ['));
    expect(heads[0]).toMatch(/^## \[\d{4}-\d{2}-\d{2}\] practice \| 今日练习小结（1 道）$/);
    expect(heads.slice(1)).toEqual(['## [2020-03-01] note | 新', '## [2020-01-01] note | 旧']);
  });
});

describe('让模型认 Markdown 里的题', () => {
  const NOTES = [
    '# Redis 笔记',
    '',
    'Redis 单线程为什么快：纯内存操作，IO 多路复用，避免线程切换。',
    '持久化有 RDB 和 AOF 两种，RDB 是快照，AOF 记录写命令。',
  ].join('\n');

  it('依据不是原文的整条丢；答案不是原文的扔掉答案，题留着', async () => {
    const f = path.join(dir, 'redis.md');
    fs.writeFileSync(f, NOTES);
    const { opts } = scripted(JSON.stringify({
      questions: [
        { question: 'Redis 单线程为什么还这么快？', quote: 'Redis 单线程为什么快', answer: '纯内存操作，IO 多路复用，避免线程切换。', topic: 'Redis' },
        { question: 'RDB 和 AOF 有什么区别？', quote: '持久化有 RDB 和 AOF 两种', answer: 'AOF 更安全但更慢（模型自己写的）', topic: null },
        { question: 'Redis 集群怎么分片？', quote: 'Redis Cluster 用 16384 个槽', answer: null },
      ],
    }));
    const r = await parseMarkdownWithModel(db, f, opts);
    expect(r.visibility).toBe('private');
    expect(r.questions.map((x) => [x.content, x.answer, x.line])).toEqual([
      ['Redis 单线程为什么还这么快？', '纯内存操作，IO 多路复用，避免线程切换。', 3],
      ['RDB 和 AOF 有什么区别？', null, 4],
    ]);
    expect(r.dropped[0]!.reason).toMatch(/依据与原文不符/);
    expect(db.prepare('SELECT COUNT(*) n FROM questions').get()).toEqual({ n: 0 });
  });

  it('格式不对一道都不收', async () => {
    const f = path.join(dir, 'redis.md');
    fs.writeFileSync(f, NOTES);
    await expect(parseMarkdownWithModel(db, f, scripted('我认出了三道题：……').opts)).rejects.toBeInstanceOf(BadMarkdown);
  });

  it('收题时对着文件再核一遍依据', () => {
    const f = path.join(dir, 'redis.md');
    fs.writeFileSync(f, NOTES);
    const r = importMarkdownLlm(db, {
      file: f,
      items: [
        { content: 'Redis 单线程为什么快？', quote: 'Redis 单线程为什么快', answer: '纯内存操作' },
        { content: '编出来的题？', quote: '文件里没有这一句' },
      ],
    });
    expect(r).toEqual({ added: 1, skippedDuplicates: 0, rejected: 1 });
    expect(db.prepare('SELECT source_ref, answer_standard FROM questions').get()).toEqual({
      source_ref: '导入自 redis.md:3（模型认的题，我已确认）',
      answer_standard: '纯内存操作',
    });
  });
});
