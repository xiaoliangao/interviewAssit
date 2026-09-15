import type { Db } from '../db/index.js';
import { NoKeychain, deletePassword, detectBackend, getPassword, setPassword } from '../util/keychain.js';
import { fetchRecent, knownDomainsFromApplications, type ClientFactory, type MailAccount } from './imap.js';
import { applyEventProposals, proposeEvents, type EventProposal } from './propose.js';

/**
 * 邮箱账号与扫描（DESIGN §7.3 / plan S2.1）。
 *
 * ## 为什么要存账号
 *
 * 之前扫信只有命令行一条路，而且每次都要手打 `--host`。账号没有任何地方
 * 记着，于是「定期扫一眼收件箱」实际上做不到 —— 而那正是这条链路的全部用处：
 * 约面信、拒信、笔试通知都躺在邮箱里，不去看就等于投递之后一直是瞎的。
 *
 * ## 密码不在这里
 *
 * 表里没有密码字段，将来也不会有。密码只进系统钥匙串。
 * 没有钥匙串就**拒绝保存**，不退化成明文 —— `data/` 会被备份、
 * 会同步到云盘、会在你打包日志发给别人排查时一起出去。
 *
 * ## 游标失败不推进
 *
 * 扫描出错时不动 `last_scan_at`。推进了就等于把那一段时间的信悄悄跳过去，
 * 而你不会知道 —— 下次扫描一切正常，只是那几天的约面信永远不会出现。
 */

export interface MailAccountRow {
  user: string;
  host: string;
  port: number;
  secure: boolean;
  mailbox: string;
  enabled: boolean;
  lastScanAt: string | null;
  lastUid: number | null;
  lastError: string | null;
  lastSeen: number;
  lastWritten: number;
}

function hydrate(r: Record<string, unknown>): MailAccountRow {
  return {
    user: r.user as string,
    host: r.host as string,
    port: r.port as number,
    secure: Number(r.secure) === 1,
    mailbox: r.mailbox as string,
    enabled: Number(r.enabled) === 1,
    lastScanAt: (r.last_scan_at as string | null) ?? null,
    lastUid: (r.last_uid as number | null) ?? null,
    lastError: (r.last_error as string | null) ?? null,
    lastSeen: (r.last_seen as number) ?? 0,
    lastWritten: (r.last_written as number) ?? 0,
  };
}

export function readMailAccount(db: Db): MailAccountRow | null {
  const r = db.prepare('SELECT * FROM mail_accounts LIMIT 1').get() as Record<string, unknown> | undefined;
  return r ? hydrate(r) : null;
}

export interface SaveMailAccountInput {
  user: string;
  host: string;
  port?: number;
  secure?: boolean;
  mailbox?: string;
  /** 一起存进钥匙串。不传就只改连接设置，不动已存的密码 */
  password?: string;
}

/**
 * 保存账号。只有一个账号 —— 多账号不是这个阶段该有的复杂度。
 *
 * 传了密码就一并写进钥匙串；钥匙串不可用时**整个保存都失败**，
 * 不会出现「连接设置存下了、密码没存」这种一半的状态。
 */
export function saveMailAccount(db: Db, input: SaveMailAccountInput): MailAccountRow {
  const user = input.user.trim().toLowerCase();
  if (!user.includes('@')) throw new Error('邮箱地址填完整，比如 you@qq.com');
  if (!input.host.trim()) throw new Error('IMAP 主机必填，比如 imap.qq.com');

  if (input.password !== undefined) {
    if (detectBackend() === 'none') throw new NoKeychain();
    if (!input.password.trim()) throw new Error('密码是空的。多数邮箱要用「应用专用密码」，不是登录密码。');
    // 先写钥匙串再写库：反过来的话钥匙串失败会留下一个连不上的账号
    setPassword(user, input.password);
  }

  const old = readMailAccount(db);
  if (old && old.user !== user) {
    // 换账号等于换一套游标。留着旧游标会让新账号从一个和它无关的时间点开始扫
    db.prepare('DELETE FROM mail_accounts').run();
  }
  db.prepare(
    `INSERT INTO mail_accounts (user, host, port, secure, mailbox)
     VALUES (?,?,?,?,?)
     ON CONFLICT(user) DO UPDATE SET
       host = excluded.host, port = excluded.port,
       secure = excluded.secure, mailbox = excluded.mailbox`,
  ).run(
    user, input.host.trim(), input.port ?? 993,
    input.secure === false ? 0 : 1, input.mailbox?.trim() || 'INBOX',
  );
  return readMailAccount(db)!;
}

/** 忘掉账号：库里的行和钥匙串里的密码一起删 */
export function forgetMailAccount(db: Db): boolean {
  const a = readMailAccount(db);
  if (!a) return false;
  try {
    deletePassword(a.user);
  } catch {
    // 钥匙串里本来就没有。库里那行照删
  }
  db.prepare('DELETE FROM mail_accounts').run();
  return true;
}

export interface MailStatus {
  account: MailAccountRow | null;
  /** 钥匙串里有没有这个账号的密码 */
  hasPassword: boolean;
  keychain: ReturnType<typeof detectBackend>;
}

export function mailStatus(db: Db): MailStatus {
  const account = readMailAccount(db);
  return {
    account,
    hasPassword: account ? Boolean(getPassword(account.user)) : false,
    keychain: detectBackend(),
  };
}

export interface MailScanResult {
  seen: number;
  /** 白名单放行、真的取了正文的 */
  kept: number;
  /** 写进 application_events 的（全部待确认） */
  written: number;
  /** 挂载有歧义的：同一家公司下有多条投递 */
  ambiguous: number;
  /** 规则判得了类型、但没匹配到任何投递的。要你人工挑一条挂上去 */
  unmatched: EventProposal[];
  /** 被白名单挡掉的，只留统计不留内容 */
  skippedReasons: Record<string, number>;
  /** 这次从哪个时间点往后看的 */
  since: string;
}

export interface MailScanOptions {
  /** 没有游标时往回看几天 */
  days?: number;
  limit?: number;
  now?: Date;
  factory?: ClientFactory;
  password?: string;
}

/**
 * 扫一遍收件箱，把能确定的写成**待确认**事件。
 *
 * 只读：不标已读、不移动、不删除。这是你自己也在用的邮箱，
 * 一个把未读标成已读的工具会让你错过真正重要的信。
 *
 * 返回值里没有邮件正文 —— 正文在 `fetchRecent` 里脱敏之后只用于判断，
 * 不往上层传，也就不可能出现在日志或界面上。
 */
export async function scanMail(db: Db, opts: MailScanOptions = {}): Promise<MailScanResult> {
  const acct = readMailAccount(db);
  if (!acct) throw new Error('还没配邮箱。去设置页填 IMAP 主机和应用专用密码。');

  const now = opts.now ?? new Date();
  // 从游标往回退一小时再开始：上一次扫描进行当中到达的信，
  // 时间戳可能落在游标之前。重叠不会重复写 —— message-id 是去重键。
  const since = acct.lastScanAt
    ? new Date(new Date(acct.lastScanAt).getTime() - 3_600_000)
    : new Date(now.getTime() - (opts.days ?? 7) * 86_400_000);

  const mail: MailAccount = {
    user: acct.user, host: acct.host, port: acct.port,
    secure: acct.secure, mailbox: acct.mailbox,
  };

  let fetched;
  try {
    fetched = await fetchRecent(mail, {
      since,
      limit: opts.limit,
      knownDomains: knownDomainsFromApplications(db),
      factory: opts.factory,
      password: opts.password,
    });
  } catch (e) {
    // 失败不推进游标。推进了等于把这一段时间的信悄悄跳过去，
    // 而下次扫描一切正常 —— 你永远不会知道漏了什么
    db.prepare('UPDATE mail_accounts SET last_error = ? WHERE user = ?')
      .run((e as Error).message.slice(0, 500), acct.user);
    throw e;
  }

  const proposals = proposeEvents(db, fetched.mails);
  const applied = applyEventProposals(db, proposals);
  const maxUid = fetched.mails.reduce((m, x) => Math.max(m, x.uid), acct.lastUid ?? 0);

  db.prepare(
    `UPDATE mail_accounts
        SET last_scan_at = ?, last_uid = ?, last_error = NULL,
            last_seen = ?, last_written = ?
      WHERE user = ?`,
  ).run(now.toISOString(), maxUid || null, fetched.seen, applied.written, acct.user);

  return {
    seen: fetched.seen,
    kept: fetched.kept,
    written: applied.written,
    ambiguous: applied.ambiguous,
    // 判得出类型、只是没找到对应投递的那些。它们没有被写入，
    // 所以下次扫描还会再出现一次 —— 现在不处理也丢不了
    unmatched: proposals.filter((p) => p.eventType && !p.applicationId),
    skippedReasons: fetched.skippedReasons,
    since: since.toISOString(),
  };
}
