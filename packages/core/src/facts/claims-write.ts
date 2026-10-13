import fs from 'node:fs';
import type { Db } from '../db/index.js';
import { newId, sha256 } from '../util/hash.js';
import { sha256File, stageFile } from '../util/atomic.js';
import { publishOp } from '../db/file-ops.js';

/**
 * 改主张状态的唯一入口（DESIGN §11.4）。
 *
 * 为什么要收口：`recordAnswer` 曾经只写 SQLite，而 `syncFacts` 每次都拿文件
 * 覆盖 `claims` 表 —— 于是当年那条「真实面试答砸就降级」的改动，会被下一次
 * `assit sync` 静默抹掉。（2026-09-30 起训练不再改账本，只改准备度；但人在
 * 主张账本里的修订走的仍是这一个入口，同样的坑同样要挡。）
 *
 * 根因不是某一行代码写错，是「谁是真源」在这类数据上没有答案。
 * 答案写在 DESIGN §11.4：`data/facts/` 的文件是真源，SQLite 是索引。
 * 所以改状态必须同时改文件，而且：
 *
 *   写文件失败就回滚并抛错 —— 写不进真源就不算发生。
 *
 * 反过来（先写文件再写库）也不行：那样文件改了、库没改，
 * 下次 sync 才会对上，而这中间界面显示的是旧值。
 */

/**
 * 会回流到文件的字段。其余字段只能由人编辑文件。
 *
 * `candidate_wording`、`boundary`、`interview_details` 是人改的，其余多半由系统改
 * （面试结果、过期 job）。两类都走同一个入口 —— 分两条路的下场是
 * 其中一条迟早忘了写文件，而那正是反向边被 sync 冲掉的原因。
 *
 * `boundary` 和 `interview_details` 2026-10-13 才加进来。之前它们「只能由人编辑文件」，
 * 而 propose 产出的 boundary 是待填模板、正式版见到模板就拦 —— 于是在界面里，
 * 从仓库长出来的要点永远进不了正式版简历，只有会手改 JSON 的人走得通。
 */
export type WritableClaimField =
  | 'verification_status'
  | 'responsibility_level'
  | 'last_verified'
  | 'candidate_wording'
  | 'boundary'
  | 'interview_details';

export const WRITABLE_CLAIM_FIELDS: WritableClaimField[] = [
  'verification_status',
  'responsibility_level',
  'last_verified',
  'candidate_wording',
  'boundary',
  'interview_details',
];

/**
 * 值在文件里是对象、在库里和事件里是 JSON 文本的字段。
 * 传进 `setClaimFields` 的也是 JSON 文本 —— 事件表只存文本，撤销时原样传回来
 */
const JSON_FIELDS = new Set<WritableClaimField>(['interview_details']);

/** 文件里写成什么。`last_verified` 空串是「从未核实」，文件里是 null，不是 "" —— 后者过不了日期校验 */
function fileValue(field: WritableClaimField, value: string): unknown {
  // 空串是「改之前没有这一栏」（事件里的 old_value），撤销回去就是空对象
  if (JSON_FIELDS.has(field)) return JSON.parse(value || '{}') as unknown;
  if (field === 'last_verified' && value === '') return null;
  return value;
}

/** 库里写成什么 */
function dbValue(field: WritableClaimField, value: string): string | null {
  if (field === 'last_verified' && value === '') return null;
  if (JSON_FIELDS.has(field) && value === '') return '{}';
  return value;
}

/** 值没变就不写：对象字段按内容比，键的先后不算变化 */
function sameValue(field: WritableClaimField, cur: string | null, value: string): boolean {
  if (JSON_FIELDS.has(field)) {
    try {
      return canonJson(JSON.parse(cur || '{}')) === canonJson(JSON.parse(value || '{}'));
    } catch {
      return false;
    }
  }
  return (cur ?? '') === value;
}

/**
 * 事件来源。这个联合类型必须和 `claim_events.source` 的 CHECK 约束一字不差
 * —— schema 是权威，类型只是它在 TS 里的影子。多写一个值的后果是运行时
 * `CHECK constraint failed`，而那时事务已经在回滚路径上了。
 *
 * `manual` 覆盖「人在界面上确认 / 撤销」；`sync` 是文件被编辑后由同步补的。
 */
export type ClaimEventSource =
  | 'manual'
  | 'sync'
  | 'real_interview'
  | 'mock_interview'
  | 'expiry_job';

export class ClaimFileUnwritable extends Error {
  constructor(claimId: string, file: string, cause: string) {
    super(
      `经历要点 ${claimId} 未能保存：无法写入文件。\n` +
        `  文件：${file}\n  原因：${cause}\n` +
        '  数据库中的修改已撤销。',
    );
    this.name = 'ClaimFileUnwritable';
  }
}

/**
 * 把 JSON 文本里某个顶层字符串字段替换掉，其余字节一个不动。
 *
 * 不用 `JSON.parse` + `JSON.stringify(obj, null, 2)` 重写：claims/*.json 里
 * 字段之间有空行、还有人写的注释式排版，整体重写会把一次改一个字段变成
 * 三十行的 diff。改注册表 YAML 时踩过同样的坑。
 *
 * 「顶层」靠括号深度判定，不靠缩进 —— `code_evidence` 里也有 `visibility`，
 * 靠正则匹配键名会改错地方。
 */
export function replaceTopLevelString(text: string, key: string, value: string): string | null {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') {
      if (!inStr) {
        // 只在深度 1 上找键。深度 0 是文件外层，>1 是嵌套对象。
        if (depth === 1) {
          const end = findStringEnd(text, i);
          if (end > 0 && text.slice(i + 1, end) === key) {
            const colon = text.indexOf(':', end);
            if (colon < 0) return null;
            let v = colon + 1;
            while (v < text.length && /\s/.test(text[v]!)) v++;
            if (text[v] !== '"') return null; // 只处理字符串值
            const vEnd = findStringEnd(text, v);
            if (vEnd < 0) return null;
            return text.slice(0, v) + JSON.stringify(value) + text.slice(vEnd + 1);
          }
          i = end; // 跳过整个键字符串
          continue;
        }
        inStr = true;
      } else {
        inStr = false;
      }
      continue;
    }
    if (inStr) continue;
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
  }
  return null;
}

/**
 * 在顶层对象的开头插一个字符串字段。
 *
 * 放在开头而不是结尾：结尾要处理「上一个字段有没有逗号」和尾随换行，
 * 开头只需要跟一个逗号，边界情况少得多。排版由后面的 parse-and-compare 兜底。
 */
export function insertTopLevelString(text: string, key: string, value: string): string | null {
  const open = text.indexOf('{');
  if (open < 0) return null;
  const rest = text.slice(open + 1);
  // 空对象 {} 单独处理：插进去不能带逗号
  if (/^\s*\}/.test(rest)) {
    return `${text.slice(0, open + 1)}\n  ${JSON.stringify(key)}: ${JSON.stringify(value)}\n${rest.replace(/^\s*/, '')}`;
  }
  return `${text.slice(0, open + 1)}\n  ${JSON.stringify(key)}: ${JSON.stringify(value)},${rest}`;
}

function findStringEnd(text: string, openQuote: number): number {
  for (let i = openQuote + 1; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '"') return i;
  }
  return -1;
}

/** 从 `start` 起的一个 JSON 值在哪里结束（不含）。对象和数组按括号配对，字符串里的括号不算 */
function valueEnd(text: string, start: number): number {
  const ch = text[start];
  if (ch === '"') {
    const e = findStringEnd(text, start);
    return e < 0 ? -1 : e + 1;
  }
  if (ch === '{' || ch === '[') {
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      const c = text[i]!;
      if (c === '"') {
        const e = findStringEnd(text, i);
        if (e < 0) return -1;
        i = e;
        continue;
      }
      if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    return -1;
  }
  // 数字、true / false / null：到下一个分隔符为止
  let i = start;
  while (i < text.length && !/[\s,}\]]/.test(text[i]!)) i++;
  return i > start ? i : -1;
}

/**
 * 把顶层某个字段的值整个换成 `raw`（已经是 JSON 文本），值可以是任何类型。
 *
 * `replaceTopLevelString` 只认字符串值，而 propose 写出来的 `"last_verified": null`
 * 不是字符串 —— 「确认」顺手写核实日期时就会卡在这里。对象字段（核对清单）同理。
 */
export function replaceTopLevelValue(text: string, key: string, raw: string): string | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      const end = findStringEnd(text, i);
      if (end < 0) return null;
      if (depth === 1 && text.slice(i + 1, end) === key) {
        let c = end + 1;
        while (c < text.length && /\s/.test(text[c]!)) c++;
        // 冒号不在后面说明这是个值，不是键（一个恰好叫这个名字的字符串值）
        if (text[c] === ':') {
          let v = c + 1;
          while (v < text.length && /\s/.test(text[v]!)) v++;
          const vEnd = valueEnd(text, v);
          if (vEnd < 0) return null;
          return text.slice(0, v) + raw + text.slice(vEnd);
        }
      }
      i = end;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
  }
  return null;
}

/** 在顶层对象开头插一个字段，值是任意 JSON 文本。理由同 `insertTopLevelString` */
function insertTopLevelValue(text: string, key: string, raw: string): string | null {
  const open = text.indexOf('{');
  if (open < 0) return null;
  const rest = text.slice(open + 1);
  if (/^\s*\}/.test(rest)) {
    return `${text.slice(0, open + 1)}\n  ${JSON.stringify(key)}: ${raw}\n${rest.replace(/^\s*/, '')}`;
  }
  return `${text.slice(0, open + 1)}\n  ${JSON.stringify(key)}: ${raw},${rest}`;
}

/** 顶层字段的值写成 JSON 文本。对象按两格缩进、整体再缩一层，和手写的文件排得一样 */
function rawJson(v: unknown): string {
  if (v && typeof v === 'object' && Object.keys(v).length > 0) {
    return JSON.stringify(v, null, 2).split('\n').join('\n  ');
  }
  return JSON.stringify(v);
}

/**
 * 写文件，并验证这次外科手术只动了要动的那几个字段。
 *
 * 这一步是上面那个字符串替换的安全网：解析改写后的 JSON，
 * 和「原对象只改这几个字段」逐字段比对，不一致就拒绝写。
 * 一个会悄悄改坏别处的精确替换，比整体重写危险得多。
 */
function nextContent(file: string, changes: [WritableClaimField, string][]): string {
  const before = fs.readFileSync(file, 'utf8');
  const beforeObj = JSON.parse(before) as Record<string, unknown>;
  const expected: Record<string, unknown> = { ...beforeObj };
  let after = before;
  for (const [field, value] of changes) {
    const v = fileValue(field, value);
    const raw = rawJson(v);
    let next = replaceTopLevelValue(after, field, raw);
    if (next === null && !(field in (JSON.parse(after) as Record<string, unknown>))) {
      // 文件里压根没有这个字段（比如从没写过 candidate_wording）。
      // 插一条进去，而不是让「改措辞」报一个要人手动编辑 JSON 的错。
      next = insertTopLevelValue(after, field, raw);
    }
    if (next === null) throw new Error(`文件里找不到顶层字段 "${field}"`);
    after = next;
    expected[field] = v;
  }
  const afterObj = JSON.parse(after) as Record<string, unknown>;
  // 按键排序后再比：新插入的字段落在开头，而展开出来的期望值把它放在末尾 ——
  // 键的顺序不同不代表内容不同，拿它当不一致会把「插入一个新字段」误判成出错。
  if (canonJson(afterObj) !== canonJson(expected)) {
    throw new Error(`改写后的 JSON 与预期不一致，拒绝写入 —— 这是精确替换出错的信号`);
  }
  return after;
}

/** 键序无关的规范化 JSON，用来做「只改了这一个字段」的比对。 */
function canonJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export interface ClaimEvent {
  source: ClaimEventSource;
  /** 指回证据：turn id、job id 等 */
  evidenceRef?: string | null;
  note: string;
}

export interface ClaimFieldChange {
  claimId: string;
  field: WritableClaimField;
  from: string;
  to: string;
  file: string;
}

export class NestedTransactionNotAllowed extends Error {
  constructor(claimId: string) {
    super(
      `不能在外层事务里改主张 ${claimId}。\n` +
        '  事实文件写不进 SQLite 的事务 —— 外层一回滚就只回滚一半：\n' +
        '  数据库回到旧值，而 JSON 文件已经是新值，下一次 sync 会把两边的分歧\n' +
        '  当成「人手改过文件」。要一次改多个字段，用一条业务命令，别自己包事务。',
    );
    this.name = 'NestedTransactionNotAllowed';
  }
}

export class ClaimNotFound extends Error {
  constructor(id: string) {
    super(`找不到经历要点 ${id}。`);
    this.name = 'ClaimNotFound';
  }
}

/**
 * 改一个主张字段：库、事件、文件，一个事务内三件事都成才算数。
 *
 * 返回 `null` 表示值没变（不写事件，也不动文件）—— 一条「从 A 改到 A」
 * 的事件只会把账本噪音化。
 */
export function setClaimField(
  db: Db,
  claimId: string,
  field: WritableClaimField,
  value: string,
  event: ClaimEvent,
): ClaimFieldChange | null {
  return setClaimFields(db, claimId, { [field]: value }, event)[0] ?? null;
}

/**
 * 一条业务命令改几个字段：同一个事务、同一次文件替换，要么都成要么都没发生。
 *
 * 为什么不是连着调两次 `setClaimField`：「确认」要同时写核实状态和核实日期，
 * 第二次失败时留下的是「已确认、没有日期」—— 而那正是校验报错、
 * 整个事实库读不出来、所有简历都生成不了的状态。
 *
 * 只返回真变了的字段。
 */
export function setClaimFields(
  db: Db,
  claimId: string,
  changes: Partial<Record<WritableClaimField, string>>,
  event: ClaimEvent,
): ClaimFieldChange[] {
  const fields = Object.keys(changes) as WritableClaimField[];
  for (const f of fields) {
    if (!WRITABLE_CLAIM_FIELDS.includes(f)) throw new Error(`字段 ${f} 不能在这里修改`);
  }
  if (fields.length === 0) return [];
  const row = db
    .prepare(`SELECT ${fields.join(', ')}, source_path FROM claims WHERE id = ?`)
    .get(claimId) as (Record<string, string | null> & { source_path: string | null }) | undefined;
  if (!row) throw new ClaimNotFound(claimId);
  const diff = fields.filter((f) => !sameValue(f, row[f] ?? null, changes[f]!));
  if (diff.length === 0) return [];

  const file = row.source_path;
  if (!file || !fs.existsSync(file)) {
    throw new ClaimFileUnwritable(claimId, file ?? '(未记录)', '该经历要点没有对应的文件');
  }

  // 不允许在调用方自己的事务里跑（code-review R08）。
  // 「在同一个回调里」不等于「在同一个事务里」：文件写不进 SQLite 的
  // 事务，外层一回滚就只回滚一半 —— 数据库回到旧值，JSON 已经是新值。
  // 与其假装能一起回滚，不如在这里挡住。
  if (db.inTransaction) throw new NestedTransactionNotAllowed(claimId);

  // ① 准备：算出新内容，写进同目录的暂存文件并 fsync。还没有人看得见它。
  let staged: string;
  let after: string;
  try {
    after = nextContent(file, diff.map((f) => [f, changes[f]!]));
    staged = stageFile(file, after);
  } catch (e) {
    throw new ClaimFileUnwritable(claimId, file, (e as Error).message);
  }
  const beforeSha = sha256File(file);
  const afterSha = sha256(after);
  const opId = newId('op-');

  // ② 提交：业务改动和这次文件操作的 prepared 记录写在同一个事务里。
  //    唯一的提交决议就在这一刻产生。
  const out: ClaimFieldChange[] = diff.map((f) => ({
    claimId, field: f, from: row[f] ?? '', to: changes[f]!, file,
  }));
  try {
    db.transaction(() => {
      for (const c of out) {
        db.prepare(`UPDATE claims SET ${c.field} = ? WHERE id = ?`).run(dbValue(c.field, c.to), claimId);
        db.prepare(
          `INSERT INTO claim_events (claim_id, field, old_value, new_value, source, evidence_ref, note)
           VALUES (?,?,?,?,?,?,?)`,
        ).run(claimId, c.field, c.from, c.to, event.source, event.evidenceRef ?? null, event.note);
      }
      db.prepare(
        `INSERT INTO file_ops (op_id, file, before_sha, after_sha, staged_path, note)
         VALUES (?,?,?,?,?,?)`,
      ).run(opId, file, beforeSha, afterSha, staged, `${claimId}.${diff.join('+')}`);
    })();
  } catch (e) {
    fs.rmSync(staged, { force: true }); // 提交前失败：清掉暂存，当没发生过
    throw e;
  }

  // ③ 发布：rename 覆盖目标、fsync 目录、标记完成。
  //    这一步失败也不再回滚 —— 提交已经产生了，启动时的恢复会补完它。
  publishOp(db, opId, staged, file);

  return out;
}

/**
 * 撤销一条事件：新增一条反向事件，不是删掉旧的（DESIGN §11.4）。
 *
 * 事件表只增不改。「这条主张被降过级又被撤回」本身是要能查的历史 ——
 * 尤其当你在下一场面试前想起「上次我是不是把这条改回来过」。
 */
export function undoClaimEvent(db: Db, eventId: number, note = '人工撤销'): ClaimFieldChange | null {
  const e = db
    .prepare('SELECT claim_id, field, old_value, new_value FROM claim_events WHERE id = ?')
    .get(eventId) as
    | { claim_id: string; field: string; old_value: string | null; new_value: string | null }
    | undefined;
  if (!e) throw new Error(`找不到事件 ${eventId}`);
  if (!WRITABLE_CLAIM_FIELDS.includes(e.field as WritableClaimField)) {
    throw new Error(`字段 ${e.field} 不是可撤销的状态字段`);
  }
  if (e.old_value === null) throw new Error('这条事件没有记录改动前的值，撤销不了');

  return setClaimField(db, e.claim_id, e.field as WritableClaimField, e.old_value, {
    source: 'manual',
    evidenceRef: String(eventId),
    note: `${note}（撤销事件 #${eventId}：${e.old_value} → ${e.new_value}）`,
  });
}

/** 系统写入的来源。文件落后判定只认这几种 —— 人手改文件不算「文件落后」。 */
const SYSTEM_SOURCES: ClaimEventSource[] = ['real_interview', 'mock_interview', 'expiry_job'];

export interface StaleFileWarning {
  claimId: string;
  field: string;
  fileValue: string;
  dbValue: string;
  source: string;
  occurredAt: string;
  note: string | null;
}

/**
 * 找出「文件落后于面试结果」的字段。
 *
 * 这是 `setClaimField` 的安全网：万一哪天又有人绕开它直接写了 DB，
 * 至少 sync 不会把结果静默冲掉，而是报出来让人决定。
 *
 * 判据：该字段最近一条事件由系统写入，且发生时间晚于文件的 mtime
 * —— 也就是「库里这个值来自面试，而文件此后没被人动过」。
 */
export function staleFileFields(
  db: Db,
  claimId: string,
  filePath: string,
  dbRow: Record<string, unknown>,
  fileRow: Record<string, unknown>,
): StaleFileWarning[] {
  let mtime: Date;
  try {
    mtime = fs.statSync(filePath).mtime;
  } catch {
    return [];
  }
  const out: StaleFileWarning[] = [];
  for (const field of WRITABLE_CLAIM_FIELDS) {
    const fileValue = fileRow[field];
    const dbValue = dbRow[field];
    if (typeof fileValue !== 'string' || typeof dbValue !== 'string') continue;
    if (fileValue === dbValue) continue;
    const ev = db
      .prepare(
        `SELECT source, occurred_at, note FROM claim_events
          WHERE claim_id = ? AND field = ?
          ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      )
      .get(claimId, field) as { source: string; occurred_at: string; note: string | null } | undefined;
    if (!ev || !SYSTEM_SOURCES.includes(ev.source as ClaimEventSource)) continue;
    // occurred_at 是 SQLite 的 UTC 无时区串，补上 Z 再比
    const at = new Date(`${ev.occurred_at.replace(' ', 'T')}Z`);
    if (Number.isNaN(at.getTime()) || at <= mtime) continue;
    out.push({
      claimId, field, fileValue, dbValue,
      source: ev.source, occurredAt: ev.occurred_at, note: ev.note,
    });
  }
  return out;
}
