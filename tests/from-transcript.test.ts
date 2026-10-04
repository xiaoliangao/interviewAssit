import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EXTRACT_SYSTEM,
  PrivacyBlocked,
  REDACT_NOTE,
  extractTurns,
  importRecording,
  importTurns,
  openDb,
  parseTurns,
  redactTranscript,
  transcribeRecording,
  type Db,
  type Provider,
  type ProviderSpec,
} from '@assit/core';
import { seedClaimFile } from './helpers.js';

let dir: string;
let src: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-fromtr-'));
  src = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-fromtr-src-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  fs.mkdirSync(path.join(dir, 'facts'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'facts', 'profile.yaml'),
    ['fields:', '  name.zh: 李工', '  name.en: Gong Li', '  phone: "13900001111"',
      '  email: li@example.net', '  wechat: ligong_wx', ''].join('\n'),
  );
  db.prepare("INSERT INTO companies (id, canonical_name) VALUES ('co-t', '腾讯科技（深圳）有限公司')").run();
  for (const a of ['腾讯科技', '鹅厂', '腾讯']) {
    db.prepare("INSERT INTO company_aliases (alias, company_id) VALUES (?, 'co-t')").run(a);
  }
  db.prepare(
    `INSERT INTO jobs (id, company_id, identity_key, title_norm, title_raw)
     VALUES ('job-t', 'co-t', 'k-t', '后端开发实习生', '后端开发实习生')`,
  ).run();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(src, { recursive: true, force: true });
});

/** 一秒的 16kHz 单声道 WAV。内容无所谓，转写用的是注入的 runner */
function wav(): Buffer {
  const data = Buffer.alloc(32_000);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16_000, 24); h.writeUInt32LE(32_000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const RAW = `
[00:00:00.000 --> 00:00:04.000]   你好李工，欢迎来腾讯科技面试，先做个自我介绍吧
[00:00:04.000 --> 00:00:09.000]   我叫李工，英文名 Gong Li，电话 13900001111，邮箱 li@example.net，微信 ligong_wx
[00:00:09.000 --> 00:00:14.000]   为什么想来鹅厂？王经理说你们组在做 Redis 迁移
[00:00:14.000 --> 00:00:20.000]   我之前在 10.0.3.7 上压测过，同组同学电话 13700009999
`;

/** 导一份录音、灌一份假转写。jobId 省略 = 没关联岗位 */
async function transcribed(jobId: string | null = 'job-t', name = '一面.wav'): Promise<string> {
  const f = path.join(src, name);
  fs.writeFileSync(f, wav());
  const id = importRecording(db, {
    file: f, jobId, label: '一面', consentConfirmedAt: new Date().toISOString(), probe: () => null,
  }).id;
  await transcribeRecording(db, id, {
    engine: { engine: 'whisper-cpp', bin: '/fake/whisper', model: '/fake/m.bin' },
    runner: async () => ({ stdout: RAW, stderr: '' }),
  });
  return id;
}

describe('第一步：确定性脱敏，给人审的稿子', () => {
  it('自己的名字、手机、邮箱、微信和这家公司的全称与别名都不在输出里，并逐项列出', async () => {
    const r = redactTranscript(db, await transcribed());
    for (const gone of ['李工', 'Gong Li', '13900001111', 'li@example.net', 'ligong_wx', '腾讯', '鹅厂']) {
      expect(r.text, gone).not.toContain(gone);
    }
    expect(r.text).toContain('我叫我');
    expect(r.text).toContain('某公司');
    // 别人的手机号和内网地址走通用规则
    expect(r.text).not.toContain('13700009999');
    expect(r.text).not.toContain('10.0.3.7');

    const all = r.removed.join('\n');
    for (const label of ['你的名字', '你的英文名', '你的手机号', '你的邮箱', '你的微信号', '公司名', '内网地址']) {
      expect(all, label).toContain(label);
    }
  });

  it('面试官的名字工具认不出来，不假装删了 —— 原样留着，并说清要你自己看', async () => {
    const r = redactTranscript(db, await transcribed());
    expect(r.text).toContain('王经理');
    expect(r.note).toBe(REDACT_NOTE);
    expect(r.note).toContain('面试官的名字');
  });

  it('没关联岗位时公司名删不了，而且要说出来', async () => {
    const r = redactTranscript(db, await transcribed(null));
    expect(r.removed.join('\n')).toContain('没关联岗位，公司名没删');
    expect(r.text).toContain('腾讯科技');
  });

  it('没转写过的录音明说，不给一段空稿', () => {
    const f = path.join(src, 'x.wav');
    fs.writeFileSync(f, wav());
    const id = importRecording(db, { file: f, consentConfirmedAt: new Date().toISOString(), probe: () => null }).id;
    expect(() => redactTranscript(db, id)).toThrow(/还没转写/);
  });
});

const GOOD = JSON.stringify([
  { question: '先做个自我介绍吧', answer: '我叫我，做后端', startSec: 0 },
  { question: '为什么想来某公司？', answer: '组里在做 Redis 迁移', startSec: 9 },
]);

/** 只认 transcript_extract 这一个任务：走错任务会落到默认的本机路由上，那里什么都没有 */
const ROUTES = { transcript_extract: { provider: 'api:mine', fallback: [] } };

function model(text: string, max: 'public' | 'private' | 'nda', seen: { system?: string; prompt: string }[] = []) {
  const spec = { id: 'api:mine', kind: 'api', model: 'fake', max_visibility: max } as ProviderSpec;
  return new Map<string, Provider>([['api:mine', {
    spec,
    isAvailable: () => true,
    async complete(req) {
      seen.push({ system: req.system, prompt: req.prompt });
      return { text };
    },
  }]]);
}

describe('第二步：模型切问答，走的是 private 那一档', () => {
  it('接入点没开「允许处理私有内容」→ PrivacyBlocked，报错指向那个开关', async () => {
    const id = await transcribed();
    const { text } = redactTranscript(db, id);
    const err = await extractTurns(db, { recordingId: id, redactedText: text },
      { registry: model(GOOD, 'public'), routes: ROUTES }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(PrivacyBlocked);
    expect((err as PrivacyBlocked).task).toBe('transcript_extract');
    expect((err as PrivacyBlocked).visibility).toBe('private');
    expect((err as Error).message).toContain('允许处理私有内容');
  });

  it('开了之后走得通；发出去的是人审过的脱敏稿，不是原文', async () => {
    const id = await transcribed();
    const reviewed = `${redactTranscript(db, id).text}\n（人审时又删掉了王经理）`.replace(/王经理/g, '面试官');
    const seen: { system?: string; prompt: string }[] = [];
    const r = await extractTurns(db, { recordingId: id, redactedText: reviewed },
      { registry: model(GOOD, 'private', seen), routes: ROUTES });

    expect(r.turns).toEqual([
      { question: '先做个自我介绍吧', answer: '我叫我，做后端', startSec: 0 },
      { question: '为什么想来某公司？', answer: '组里在做 Redis 迁移', startSec: 9 },
    ]);
    expect(r.provider).toBe('api:mine');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.system).toBe(EXTRACT_SYSTEM);
    expect(seen[0]!.prompt).not.toContain('王经理');
    expect(seen[0]!.prompt).not.toContain('13900001111');
  });

  it('模型返回垃圾 → 空数组，库里一条 turn 都没写', async () => {
    const id = await transcribed();
    const r = await extractTurns(db, { recordingId: id, redactedText: '稿子' },
      { registry: model('我觉得这场面试你表现不错', 'private'), routes: ROUTES });
    expect(r.turns).toEqual([]);
    expect((db.prepare('SELECT COUNT(*) n FROM interview_turns').get() as { n: number }).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) n FROM interview_sessions').get() as { n: number }).n).toBe(0);
  });

  it('解析容忍 ``` 包裹；没有问题的那一项丢掉，startSec 不是数就是 null', () => {
    const t = parseTurns('```json\n[{"question":"Q1","answer":"A1","startSec":"12"},{"answer":"孤零零的回答"},{"question":"Q2"}]\n```');
    expect(t).toEqual([
      { question: 'Q1', answer: 'A1', startSec: null },
      { question: 'Q2', answer: '', startSec: null },
    ]);
    expect(parseTurns('{"question":"不是数组"}')).toEqual([]);
  });
});

describe('第三步：入库不带自评，所以不动账本', () => {
  it('建出一场真实面试，挂着这份录音和它的岗位；回答有值、自评为空；挂上的主张一个字没变', async () => {
    const id = await transcribed();
    const c = seedClaimFile(db, dir, {
      id: 'claim-redis', responsibility_level: '主导方案或交付', verification_status: '已确认',
    });
    const before = fs.readFileSync(c.file, 'utf8');
    const events0 = (db.prepare('SELECT COUNT(*) n FROM claim_events').get() as { n: number }).n;

    const r = importTurns(db, {
      recordingId: id,
      label: '腾讯一面',
      turns: [
        { question: '先做个自我介绍吧', answer: '我叫我，做后端' },
        // 挂了主张的一问，而且真实面试 —— recordAnswer 走 failed 会当场降级
        { question: 'Redis 迁移你具体做了什么？', answer: '嗯……这块我不太记得了', claimId: c.id },
        { question: '有什么想问我们的？', answer: '' },
      ],
    });

    const s = db.prepare('SELECT kind, recording_id, job_id, label FROM interview_sessions WHERE id = ?')
      .get(r.sessionId) as { kind: string; recording_id: string; job_id: string; label: string };
    expect(s).toEqual({ kind: 'real', recording_id: id, job_id: 'job-t', label: '腾讯一面' });

    const turns = db.prepare('SELECT answer, verdict FROM interview_turns WHERE session_id = ? ORDER BY seq')
      .all(r.sessionId) as { answer: string | null; verdict: string | null }[];
    expect(turns).toHaveLength(3);
    expect(turns.map((t) => t.answer)).toEqual(['我叫我，做后端', '嗯……这块我不太记得了', null]);
    for (const t of turns) expect(t.verdict).toBeNull();

    // 不触发反向边的证明：库里、文件里，责任等级和核实状态都没动，账本没多一条事件
    const claim = db.prepare('SELECT responsibility_level, verification_status FROM claims WHERE id = ?')
      .get(c.id) as { responsibility_level: string; verification_status: string };
    expect(claim).toEqual({ responsibility_level: '主导方案或交付', verification_status: '已确认' });
    expect(fs.readFileSync(c.file, 'utf8')).toBe(before);
    expect((db.prepare('SELECT COUNT(*) n FROM claim_events').get() as { n: number }).n).toBe(events0);
  });

  it('同一份录音导两次：第二次抛错，库里的 turn 数不变', async () => {
    const id = await transcribed();
    importTurns(db, { recordingId: id, label: '一面', turns: [{ question: 'Q', answer: 'A' }] });
    const n = (db.prepare('SELECT COUNT(*) n FROM interview_turns').get() as { n: number }).n;
    expect(() => importTurns(db, { recordingId: id, label: '一面again', turns: [{ question: 'Q2', answer: 'A2' }] }))
      .toThrow(/已经有一场面经（一面）/);
    expect((db.prepare('SELECT COUNT(*) n FROM interview_turns').get() as { n: number }).n).toBe(n);
    expect((db.prepare('SELECT COUNT(*) n FROM interview_sessions').get() as { n: number }).n).toBe(1);
  });

  it('一条问答都没有就不存，也不留一场空会话', async () => {
    const id = await transcribed();
    expect(() => importTurns(db, { recordingId: id, label: '一面', turns: [{ question: '  ', answer: 'A' }] }))
      .toThrow(/一条问答都没有/);
    expect((db.prepare('SELECT COUNT(*) n FROM interview_sessions').get() as { n: number }).n).toBe(0);
  });
});
