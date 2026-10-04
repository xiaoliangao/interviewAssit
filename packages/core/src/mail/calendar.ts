import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/index.js';
import { ensureDir, paths } from '../util/paths.js';

/**
 * 日历导出（DESIGN §7.4）。
 *
 * 排期本身存在库里（`apply/schedule.ts`），这里只负责把它变成 .ics。
 *
 * ## description 里不放主张
 *
 * 原来这里会写「要复习的主张：c1、c3」。它的出发点是对的 ——
 * 一个只写「14:00 某某科技二面」的日历条目和手机自带提醒没区别，
 * 带上要复习的东西才连回了事实库。
 *
 * 但 .ics 导进系统日历之后会同步到 iCloud / Google，而 §7.4 明确写着
 * 「私有 claim／内部细节不随日历云同步外发」。主张 id 看着无害，
 * 直到某一条叫 `claim-inventory-oversell-fix` —— 那是你项目的名字。
 * 所以只写数量，回 Chapter & Verse 里看是哪几条。连回事实库这件事不需要把内容带出去。
 */

export interface CalendarEvent {
  uid: string;
  title: string;
  startAt: string;
  durationMin: number;
  location?: string;
  /** 只用来数个数。内容不进 .ics —— 它会同步到日历云 */
  claimIds?: string[];
  notes?: string;
  applicationId?: string;
  /** 改期／取消递增。日历据此认出「这是同一场，时间变了」 */
  sequence?: number;
  cancelled?: boolean;
}

function icsTime(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** RFC 5545 要求超过 75 字节折行，续行以空格开头。不折的话部分日历应用会截断。 */
function fold(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let i = 0;
  while (i < bytes.length) {
    const take = i === 0 ? 75 : 74;
    // 不能从多字节字符中间切开
    let end = Math.min(i + take, bytes.length);
    while (end > i && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end -= 1;
    out.push((i === 0 ? '' : ' ') + bytes.subarray(i, end).toString('utf8'));
    i = end;
  }
  return out.join('\r\n');
}

function esc(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

export function toIcs(events: CalendarEvent[]): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//assit-interview//CN', 'CALSCALE:GREGORIAN'];
  for (const e of events) {
    const end = new Date(new Date(e.startAt).getTime() + e.durationMin * 60_000).toISOString();
    // 只写数量和一句「回 Chapter & Verse 里看」。主张 id 本身可能就是项目名，
    // 而这份 .ics 会被同步到日历云（§7.4）
    const desc = [
      e.notes,
      e.claimIds?.length ? `面试前请复习本场涉及的 ${e.claimIds.length} 条经历要点，可在 Chapter & Verse 的备面资料中查看。` : '',
    ].filter(Boolean).join('\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `SEQUENCE:${e.sequence ?? 0}`,
      `DTSTAMP:${icsTime(new Date().toISOString())}`,
      `DTSTART:${icsTime(e.startAt)}`,
      `DTEND:${icsTime(end)}`,
      fold(`SUMMARY:${esc(e.title)}`),
      ...(e.location ? [fold(`LOCATION:${esc(e.location)}`)] : []),
      ...(desc ? [fold(`DESCRIPTION:${esc(desc)}`)] : []),
      // 取消要明确标出来，而不是把这条从文件里删掉：
      // 删掉的话再导入一次，日历里那条原封不动还在
      ...(e.cancelled ? ['STATUS:CANCELLED', 'METHOD:CANCEL'] : ['STATUS:CONFIRMED']),
      // 提前一小时提醒。面试前一小时是复习那几条主张的最后窗口。
      ...(e.cancelled
        ? []
        : ['BEGIN:VALARM', 'TRIGGER:-PT1H', 'ACTION:DISPLAY', 'DESCRIPTION:面试前复习', 'END:VALARM']),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

export function writeIcs(events: CalendarEvent[], file?: string): string {
  const out = file ?? path.join(ensureDir(path.join(paths.out, 'calendar')), `assit-${Date.now()}.ics`);
  ensureDir(path.dirname(out));
  fs.writeFileSync(out, toIcs(events), 'utf8');
  return out;
}

/**
 * 在 macOS 上直接打开 .ics，让系统日历接管导入。
 *
 * 刻意不用 osascript 直接往日历里写。 那需要自动化权限，
 * 而且会绕过用户的「导入到哪个日历」选择 —— 一个悄悄往你工作日历里
 * 塞条目的工具，第一次塞错地方你就再也不会信它。
 */
export function openIcs(file: string): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync('open', [file], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * 为一场面试凑出「该复习哪几条」。
 *
 * 优先级：这条投递用过的 claim（简历里真写了的）→ 最近答砸过的。
 * 后者是那条反向边的正向用法：面试里答砸过的，下次面试前先看它。
 */
export function claimsToReview(db: Db, applicationId: string, limit = 5): string[] {
  // 这条投递发出的那份简历里真写了哪几条主张。
  // 经 resume_versions.rendered_sha256 对上 —— applications 存的是那份 PDF 的 hash。
  const used = db
    .prepare(
      `SELECT DISTINCT rb.claim_id FROM resume_bullets rb
         JOIN resume_versions rv ON rv.id = rb.resume_version_id
         JOIN applications a ON a.resume_sha256 = rv.rendered_sha256
        WHERE a.id = ?`,
    )
    .all(applicationId) as { claim_id: string }[];

  const shaky = db
    .prepare(
      `SELECT t.claim_id, COUNT(*) n FROM interview_turns t
        WHERE t.claim_id IS NOT NULL AND t.verdict IN ('failed','shaky')
        GROUP BY t.claim_id ORDER BY n DESC LIMIT ?`,
    )
    .all(limit) as { claim_id: string }[];

  const out: string[] = [];
  for (const r of [...used, ...shaky]) {
    if (r.claim_id && !out.includes(r.claim_id)) out.push(r.claim_id);
    if (out.length >= limit) break;
  }
  return out;
}
