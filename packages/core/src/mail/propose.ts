import type { Db } from '../db/index.js';
import { logApplicationEvent } from '../apply/index.js';
import { CATEGORY_TO_EVENT, classifyBySubject, type MailCategory } from './classify.js';

/**
 * 邮件 → 投递事件的提议（DESIGN §7.3）。
 *
 * 这一层以前不存在，后果很具体：`application_events` 没有任何写入方，
 * 于是投递管线的后半段、日历、漏斗全部空转 —— 表和函数都在，
 * `logApplicationEvent` 零调用，`mail scan --apply` 声明了这个选项却从不读它。
 *
 * 三条不能动的规矩：
 *
 * 1. 写入的事件一律 `confirmed_by_user = 0`。 邮件分类一定会误判，
 *    而「一封『很遗憾』可能是另一个岗位的」。未确认的事件不改投递状态、不进漏斗。
 * 2. 匹配不上就不写。 宁可少一条提议，也不要往一条无关的投递上挂事件 ——
 *    你之后看到的将是一个自信的错误答案。
 * 3. 歧义要带出来，不能藏。 同一家公司投过两个岗时，事件挂在哪一条上
 *    是个猜测；猜测必须写进 `detail`，让确认的人看得见。
 */

export interface MailLike {
  messageId: string;
  from: string;
  subject: string;
  date: string;
}

export interface EventProposal {
  messageId: string;
  subject: string;
  from: string;
  date: string;
  category: MailCategory | null;
  eventType: string | null;
  applicationId: string | null;
  /** 同域下有几条候选投递。>1 表示这次挂载是个猜测 */
  candidates: number;
  company: string | null;
  /** 不能写入时的原因。空字符串表示可以写 */
  blocked: string;
}

function domainOf(addr: string): string | null {
  const m = /@([^\s>]+)/.exec(addr);
  return m ? m[1]!.toLowerCase().replace(/^www\./, '') : null;
}

interface AppRow {
  id: string;
  company: string;
  host: string | null;
  sent_at: string;
}

function candidateApplications(db: Db): AppRow[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.sent_at, c.canonical_name company, p.url
         FROM applications a
         JOIN companies c ON c.id = a.company_id
         JOIN postings p ON p.id = a.posting_id
        ORDER BY a.sent_at DESC`,
    )
    .all() as { id: string; sent_at: string; company: string; url: string | null }[];
  return rows.map((r) => {
    let host: string | null = null;
    try {
      host = r.url ? new URL(r.url).hostname.replace(/^www\./, '').toLowerCase() : null;
    } catch {
      host = null;
    }
    return { id: r.id, company: r.company, host, sent_at: r.sent_at };
  });
}

/** 发件域和投递链接的域算同一家：`jobs.bytedance.com` 对 `bytedance.com`。 */
function sameOrg(mailDomain: string, host: string): boolean {
  const a = mailDomain.split('.').slice(-2).join('.');
  const b = host.split('.').slice(-2).join('.');
  return a === b;
}

export function proposeEvents(db: Db, mails: MailLike[]): EventProposal[] {
  const apps = candidateApplications(db);
  return mails.map((m) => {
    const category = classifyBySubject(m.subject);
    const eventType = category ? CATEGORY_TO_EVENT[category] : null;
    const base = {
      messageId: m.messageId, subject: m.subject, from: m.from, date: m.date,
      category, eventType,
    };
    if (!category) {
      return { ...base, applicationId: null, candidates: 0, company: null, blocked: '规则判不了，该问模型了' };
    }
    if (!eventType) {
      return { ...base, applicationId: null, candidates: 0, company: null,
        blocked: category === 'recruiter_outreach' ? '猎头主动来信，不属于某一条投递' : '与投递无关' };
    }
    const dom = domainOf(m.from);
    if (!dom) {
      return { ...base, applicationId: null, candidates: 0, company: null, blocked: '发件地址解析不出域名' };
    }
    const hits = apps.filter((a) => a.host && sameOrg(dom, a.host));
    if (hits.length === 0) {
      // 匹配不上就不写。往一条无关的投递上挂事件，比没有这条事件糟得多。
      return { ...base, applicationId: null, candidates: 0, company: null,
        blocked: `没有匹配到投递（发件域 ${dom}）` };
    }
    // 多条候选时挂最近投的那条 —— 但这是猜测，必须说出来。
    const pick = hits[0]!;
    return { ...base, applicationId: pick.id, candidates: hits.length, company: pick.company, blocked: '' };
  });
}

export interface ApplyProposalsResult {
  written: number;
  skipped: { subject: string; reason: string }[];
  ambiguous: number;
}

/**
 * 把可写的提议落进 `application_events`。
 *
 * 每一条都 `confirmed = false`：不改投递状态、不进漏斗，
 * 等你在投递管线里点过才算数。
 */
export function applyEventProposals(db: Db, proposals: EventProposal[]): ApplyProposalsResult {
  const out: ApplyProposalsResult = { written: 0, skipped: [], ambiguous: 0 };
  const write = db.transaction(() => {
    for (const p of proposals) {
      if (p.blocked || !p.applicationId || !p.eventType) {
        out.skipped.push({ subject: p.subject, reason: p.blocked || '没有可写的事件类型' });
        continue;
      }
      // 同一封信重复扫到不该重复写。message-id 是去重键。
      const dup = db
        .prepare('SELECT 1 FROM application_events WHERE evidence_ref = ? AND event_type = ?')
        .get(p.messageId, p.eventType);
      if (dup) {
        out.skipped.push({ subject: p.subject, reason: '这封信已经提议过了' });
        continue;
      }
      const detail =
        p.candidates > 1
          ? `邮件主题：${p.subject}\n⚠️ ${p.company} 下有 ${p.candidates} 条投递，这里挂在最近投的那条上 —— 确认前先核对是不是这个岗位`
          : `邮件主题：${p.subject}`;
      if (p.candidates > 1) out.ambiguous++;
      logApplicationEvent(db, p.applicationId, {
        type: p.eventType,
        source: 'email',
        occurredAt: p.date,
        evidenceRef: p.messageId,
        detail,
        confirmed: false, // ← 硬编码。邮件永远不能直接改投递状态
      });
      out.written++;
    }
  });
  write();
  return out;
}

/**
 * 手动把一封没匹配上的信挂到某条投递上。
 *
 * 规则匹配靠的是发件域和投递链接的域对得上。这在两种常见情况下会落空：
 * HR 用个人邮箱或第三方招聘系统发信（域对不上），以及你从粘贴入库的岗位
 * 投出去、posting 根本没有 url。这两种都不是错误，只是机器判不了 ——
 * 判不了就交给人，而不是猜一个挂上去。
 *
 * 挂上之后仍然是**待确认**：手动选的是「这封信属于哪条投递」，
 * 不是「这件事真的发生了」。后者要你在时间线上再点一次。
 */
export function attachProposal(db: Db, p: EventProposal, applicationId: string): boolean {
  if (!p.eventType) throw new Error('这封信没有可写的事件类型，挂上去也不知道算什么。');
  const app = db.prepare('SELECT id FROM applications WHERE id = ?').get(applicationId);
  if (!app) throw new Error(`找不到投递记录 ${applicationId}`);

  const dup = db
    .prepare('SELECT 1 FROM application_events WHERE evidence_ref = ? AND event_type = ?')
    .get(p.messageId, p.eventType);
  if (dup) return false;

  logApplicationEvent(db, applicationId, {
    type: p.eventType,
    source: 'email',
    occurredAt: p.date,
    evidenceRef: p.messageId,
    detail: `邮件主题：${p.subject}\n（规则没匹配上，是你手动挂到这条投递上的）`,
    confirmed: false,
  });
  return true;
}
