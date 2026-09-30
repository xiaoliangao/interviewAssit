import { readTranscript } from '../audio/transcribe.js';
import type { Db } from '../db/index.js';
import { readProfileDraft } from '../facts/edit.js';
import { complete } from '../models/complete.js';
import { scrubSecrets } from '../models/redact.js';
import type { RouterOptions } from '../models/router.js';
import { saveAnswerText } from './followup.js';
import { addTurn, startSession } from './session.js';

/**
 * 录音 → 面经（plan S3.3「录音→会话」）。
 *
 * 链路：**转写文本 → 确定性脱敏 → 人看一眼并改 → 模型切成问答 → 人看一眼并改 → 入库**。
 * 两处「人看一眼」都不能省：第一处挡的是工具认不出的东西（面试官的名字、
 * 内部系统名），第二处挡的是模型切错的地方（把面试官的话归到你名下）。
 *
 * 入库的问答**不带自评**。自评是这个系统唯一的反向边（session.ts 的 recordAnswer），
 * 它会记准备度、真实面试答砸还会进复核清单 —— 而「从录音里提出来」不是一次判断，
 * 是一次誊写。判断留给你之后在逐题复盘里自己做。
 */

/** 工具认不出、也不假装认得出的那一类。界面原样显示 */
export const REDACT_NOTE = '面试官的名字、部门、内部系统名，工具认不出来，你自己看一遍';

export interface RedactedTranscript {
  text: string;
  /** 删了什么，逐项说。给人审的，所以写人话 */
  removed: string[];
  note: string;
}

/** 通用规则的名字 → 界面上的说法 */
const SECRET_LABEL: Record<string, string> = {
  'cn-phone': '手机号',
  email: '邮箱',
  'internal-ipv4': '内网地址',
  'internal-host': '内网主机名',
  'connection-string': '连接串',
  'secret-assignment': '密码 / 密钥赋值',
  bearer: '令牌',
  jwt: '令牌',
  'aws-access-key': '云服务密钥',
  'aws-secret': '云服务密钥',
  'github-token': '代码托管令牌',
  'openai-style-key': '接口密钥',
  'slack-token': '聊天工具令牌',
  'private-key-block': '私钥',
};

function replaceAll(text: string, needle: string, to: string): { text: string; hit: boolean } {
  if (!needle) return { text, hit: false };
  const parts = text.split(needle);
  return { text: parts.join(to), hit: parts.length > 1 };
}

/**
 * 第一步：确定性脱敏。产出给人审的稿子，不是给模型的。
 *
 * 不调模型：一个会把你的名字「理解」错的脱敏器，比没有脱敏器更糟 ——
 * 它给了你一个已经处理过的错觉。这里只删确定能删的，删不了的明说。
 */
export function redactTranscript(db: Db, recordingId: string): RedactedTranscript {
  const rec = db.prepare('SELECT job_id FROM interview_recordings WHERE id = ?').get(recordingId) as
    | { job_id: string | null }
    | undefined;
  if (!rec) throw new Error(`找不到录音 ${recordingId}`);
  const t = readTranscript(db, recordingId);
  if (!t) throw new Error('这份录音还没转写。先转写，再提问答。');

  let text = t.text;
  const removed: string[] = [];

  // 先删自己：档案里的原文是确定的，删掉之后通用规则就不会把它当成「一个手机号」
  const f = readProfileDraft().fields;
  const self: [string | undefined, string, string][] = [
    [f['name.zh'], '我', '你的名字'],
    [f['name.en'], '我', '你的英文名'],
    [f.phone, '«手机»', '你的手机号'],
    [f.email, '«邮箱»', '你的邮箱'],
    [f.wechat, '«微信»', '你的微信号'],
  ];
  for (const [value, to, label] of self) {
    const v = value?.trim();
    // 一个字的名字不删：替换掉的会是满篇的同一个字
    if (!v || [...v].length < 2) continue;
    const r = replaceAll(text, v, to);
    text = r.text;
    if (r.hit) removed.push(`${label} → ${to}`);
  }

  // 再删公司：这份录音关联的岗位是哪家，那家的全称和别名都换掉
  if (rec.job_id) {
    const names = db
      .prepare(
        `SELECT c.canonical_name n FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.id = ?
         UNION
         SELECT a.alias n FROM jobs j JOIN company_aliases a ON a.company_id = j.company_id WHERE j.id = ?`,
      )
      .all(rec.job_id, rec.job_id) as { n: string }[];
    // 长的先换：「腾讯科技（深圳）有限公司」要整个换掉，而不是先把「腾讯」换了剩一截
    const sorted = names.map((x) => x.n.trim()).filter((n) => [...n].length >= 2)
      .sort((a, b) => b.length - a.length);
    const hits: string[] = [];
    for (const n of sorted) {
      const r = replaceAll(text, n, '某公司');
      text = r.text;
      if (r.hit) hits.push(n);
    }
    if (hits.length > 0) removed.push(`公司名 ${hits.map((h) => `「${h}」`).join('')} → 某公司`);
  } else {
    removed.push('没关联岗位，公司名没删');
  }

  // 最后是通用规则：别人的手机号、邮箱、内网地址、密钥
  const s = scrubSecrets(text);
  text = s.text;
  const generic = [...new Set(s.removed.map((r) => SECRET_LABEL[r] ?? r))];
  if (generic.length > 0) removed.push(`其他：${generic.join('、')}`);

  return { text, removed, note: REDACT_NOTE };
}

export interface ExtractedTurn {
  question: string;
  answer: string;
  startSec: number | null;
}

export interface ExtractedTurns {
  turns: ExtractedTurn[];
  provider: string;
  model: string;
}

export const EXTRACT_SYSTEM = `你在整理一场技术面试的转写稿，把它切成「面试官的问题 + 候选人的回答」。

规则：
1. **只做切分，不做评价。** 不要输出任何评分、对错判断、改进建议 —— 那不是你的事。
2. 面试官说的话归 question，候选人说的话归 answer。一个问题连着几句追问时，每一问单独成一项。
3. 开场寒暄丢掉；候选人的自我介绍保留成一项（question 写「自我介绍」）。
4. 原话照抄，只去掉「嗯」「那个」这类口头禅，不改写、不总结、不补全没说出口的内容。
5. 稿子里的「我」「某公司」「«手机»」这类是脱敏占位，原样保留。
6. 能从稿子里看出时间就给 startSec（秒，数字），看不出就给 null。
7. 输出 JSON 数组：[{"question": "...", "answer": "...", "startSec": 12.5}]。不要输出别的。`;

/** 单独抽出来：模型乱返回时会怎样，不连模型也要测得到 */
export function parseTurns(text: string): ExtractedTurn[] {
  const raw = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: ExtractedTurn[] = [];
  for (const item of parsed) {
    const o = item as { question?: unknown; answer?: unknown; startSec?: unknown };
    const question = typeof o.question === 'string' ? o.question.trim() : '';
    const answer = typeof o.answer === 'string' ? o.answer.trim() : '';
    // 没有问题的那一项不是一轮问答。回答可以空（问了但你没答上），问题不能
    if (!question) continue;
    const sec = typeof o.startSec === 'number' && Number.isFinite(o.startSec) ? o.startSec : null;
    out.push({ question, answer, startSec: sec });
  }
  return out;
}

/**
 * 第二步：模型切问答。**输入的是人审过的脱敏稿，不是原文。**
 *
 * 敏感级是 `private` 而不是 `nda`：原始转写是 nda（里面有对方的声音变成的文字），
 * 但这一步的输入是你亲手审过的脱敏派生稿。plan §2.2「公开材料是单独审阅过的
 * 派生版本，不修改原件敏感级」—— 这里同理往下降一档，原件 artifact 的级别不动。
 * 于是接自己的 API key、在那个接入点上打开「允许处理私有内容」就能用。
 *
 * 模型给不出可用的切分时返回空数组而不是抛错：界面据此说「你可以手动加」，
 * 手动加是这条链路本来就支持的。
 */
export async function extractTurns(
  db: Db,
  input: { recordingId: string; redactedText: string },
  opts: RouterOptions = {},
): Promise<ExtractedTurns> {
  const rec = db.prepare('SELECT id FROM interview_recordings WHERE id = ?').get(input.recordingId);
  if (!rec) throw new Error(`找不到录音 ${input.recordingId}`);
  const text = input.redactedText.trim();
  if (!text) throw new Error('脱敏稿是空的，没有东西可以切。');
  const r = await complete(
    { task: 'transcript_extract', visibility: 'private', system: EXTRACT_SYSTEM, prompt: text, maxTokens: 8192 },
    { db, ...opts },
  );
  return { turns: parseTurns(r.text), provider: r.provider, model: r.model };
}

export interface ImportTurnsInput {
  recordingId: string;
  label: string;
  /** claimId 可选：人审的时候认出了「这一问问的是哪条主张」就挂上，认不出就不挂 */
  turns: { question: string; answer: string; claimId?: string | null }[];
}

/**
 * 第三步：入库。一个事务，**不带自评**，所以不会走反向边。
 *
 * 用 `saveAnswerText` 而不是 `recordAnswer`：前者只把你说的话记下来，
 * 后者会顺着自评记准备度、把真实面试答砸的主张送进复核清单。
 * 一次誊写不该有这种后果。（2026-09-30 之前后者还会直接降责任等级。）
 */
export function importTurns(db: Db, input: ImportTurnsInput): { sessionId: string; turnIds: string[] } {
  const rec = db.prepare('SELECT id, job_id FROM interview_recordings WHERE id = ?').get(input.recordingId) as
    | { id: string; job_id: string | null }
    | undefined;
  if (!rec) throw new Error(`找不到录音 ${input.recordingId}`);
  const label = input.label.trim();
  if (!label) throw new Error('给这场面经起个名字');
  const turns = input.turns
    .map((t) => ({ question: t.question.trim(), answer: t.answer.trim(), claimId: t.claimId ?? null }))
    .filter((t) => t.question);
  if (turns.length === 0) throw new Error('一条问答都没有。至少留一条再存。');

  return db.transaction(() => {
    // 查重放在事务里：两次点击挤在一起时，第二次看得见第一次写的那一行
    const dup = db.prepare('SELECT label FROM interview_sessions WHERE recording_id = ?').get(rec.id) as
      | { label: string }
      | undefined;
    if (dup) throw new Error(`这份录音已经有一场面经（${dup.label}），去面经里看。`);

    const sessionId = startSession(db, { kind: 'real', label, jobId: rec.job_id, recordingId: rec.id });
    const turnIds: string[] = [];
    for (const t of turns) {
      const turnId = addTurn(db, { sessionId, question: t.question, claimId: t.claimId });
      // 没答上的那一问也留着：它恰恰是复盘最该看的
      if (t.answer) saveAnswerText(db, turnId, t.answer);
      turnIds.push(turnId);
    }
    return { sessionId, turnIds };
  })();
}
