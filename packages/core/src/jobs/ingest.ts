import type { Posting, SeekingKind } from '@assit/contract';
import { putArtifact, readArtifact } from '../artifacts.js';
import type { Db } from '../db/index.js';
import { identityKey, normalizeTitle, resolveCompany, salaryConflict } from '../dedup/index.js';
import { newId, sha256 } from '../util/hash.js';
import { coverage, parseJob, type ParsedAttrs, type StoredAttrs } from './parse.js';

/**
 * 岗位入库：归一化 → 公司归并 → 去重 → 三态解析 → 落库。
 *
 * 所有采集通道（粘贴、ATS 接口、浏览器扩展、CDP）都汇到这里，
 * 走的是同一条路径。这样「换一个采集通道」永远只是换数据来源，
 * 不会变成「又要把下游逻辑重写一遍」。
 */

/**
 * 职能族。投递去重用的是它，不是职位名 —— 你可能想投同一家的后端和 SRE。
 * 打分时它还是一道闸：不是你那一行的岗位要沉底（见 rubric.profile.target_roles）。
 *
 * 顺序即优先级，而且分两段：
 *
 * 1. 先判职能词（manager / designer）。一个标题同时有职能和领域两个维度，
 *    「Infrastructure Product Manager」的领域是基础设施、职能是产品经理 ——
 *    它是个 PM 岗，不是 SRE 岗。领域词排前面会把它判错。
 * 2. 再判领域词，具体的在前、泛化的在后。
 *    「Software Engineer, Frontend Platform」要先被 frontend 接住，
 *    否则会被最后那条泛化规则吞掉。
 */
const ROLE_FAMILIES: [RegExp, string][] = [
  // ── 工程管理：和 IC 岗不是一回事，单独一族让你自己决定投不投 ──
  [/((manager|director|head|\bvp\b|负责人|总监),?\s*(of\s*)?(software|engineering|研发|技术)|engineering\s*manager|技术经理)/i, 'em'],
  // ── 职能词优先 ──
  [/(产品经理|product\s*manager|program\s*manager|\btpm\b|\bpm\b)/i, 'pm'],
  [/(设计师|designer|\bux\b|user\s*experience)/i, 'design'],
  // ── 领域词 ──
  [/(sre|site\s*reliability|运维|devops|基础架构|平台工程|\binfrastructure\b|platform\s*engineer|production\s*engineer)/i, 'sre'],
  [/(前端|frontend|front[- ]end|web开发|h5|小程序|客户端|android|ios|移动端|mobile\s*engineer|ui\s*engineer)/i, 'frontend'],
  [/(算法|machine\s*learning|\bml\b|深度学习|nlp|computer\s*vision|推荐|搜索算法|大模型|\bllm\b|applied\s*scientist|research\s*scientist|\bai\b.*(engineer|scientist))/i, 'algo'],
  [/(数据开发|数据工程|数仓|大数据|data\s*(engineer|scientist|analyst)|analytics\s*engineer|etl|\bbi\b)/i, 'data'],
  [/(测试|\bqa\b|quality\s*engineer|测开|\bsdet\b|test\s*engineer)/i, 'qa'],
  [/(安全|security\s*engineer|appsec|渗透|penetration)/i, 'security'],
  [/(架构师|architect)/i, 'architect'],
  [/(全栈|full[- ]?stack)/i, 'fullstack'],
  // 「后台」是国内（尤其腾讯系）对后端最常用的说法，和「后端」同义。
  // 不加这个词，「后台开发工程师」会掉进最后的 swe 兜底 —— 真实数据里这是个大洞。
  // 放在 frontend 之后是安全的：「后台管理系统前端开发」已经先被 frontend 接走了。
  [/(后端|后台|服务端|backend|back[- ]end|server[- ]side|java|golang|\bgo\b|python|服务器开发)/i, 'backend'],
  // ── 非技术职能：排在领域判定之后 ──
  // 放前面会把「Data Scientist, Finance」判成 other —— 那里的 Finance 是
  // 领域限定词而不是职能。放这里既能接住「Director, People Partners」
  // （所有领域规则都不匹配后才轮到它），又不会误伤带业务后缀的技术岗。
  [/(recruiter|talent\s*(acquisition|partner)|people\s*(partner|operations)|人力资源|招聘|counsel|legal|法务|marketing|市场营销|\bsales\b|销售|account\s*(executive|manager)|finance|财务|accounting|customer\s*(success|support|enablement)|客服|\bgtm\b)/i, 'other'],
  // 泛化兜底：明确是工程岗，但看不出是哪一类。
  // 标成 swe 而不是硬猜成 backend —— 猜错会让一个前端岗混进你的高分列表，
  // 而 core_stack 那一维本来就能把它区分开（它的 JD 会写 React 而不是 Go）。
  [/(software\s*engineer|\bswe\b|开发工程师|研发工程师|\bengineer\b)/i, 'swe'],
];

export function roleFamily(title: string): string {
  const t = normalizeTitle(title);
  for (const [re, fam] of ROLE_FAMILIES) if (re.test(t)) return fam;
  return 'other';
}

/**
 * 职能族的中文名。
 *
 * 内部值保持英文（它是 `jobs.role_family` 的取值，改了要迁移数据），
 * 但界面上不该出现 `fullstack` / `sre` 这种东西 —— 那是给写代码的人看的，
 * 不是给正在挑岗位的人看的。这张表只管显示。
 */
export const ROLE_LABELS: Record<string, string> = {
  backend: '后端开发',
  frontend: '前端 / 客户端',
  fullstack: '全栈开发',
  sre: '运维 / SRE',
  algo: '算法',
  data: '数据开发',
  qa: '测试',
  security: '安全',
  architect: '架构师',
  pm: '产品经理',
  design: '设计',
  em: '技术管理',
  swe: '研发（未细分）',
  other: '非技术 / 其他',
};

export function roleLabel(family: string | null | undefined): string {
  if (!family) return '未判定';
  return ROLE_LABELS[family] ?? family;
}

/** 界面上可勾选的职能。顺序按国内技术岗的常见程度排。 */
export const ROLE_CHOICES: { value: string; label: string }[] = [
  'backend', 'frontend', 'fullstack', 'algo', 'data', 'sre', 'qa',
  'security', 'architect', 'swe', 'em', 'pm', 'design', 'other',
].map((value) => ({ value, label: ROLE_LABELS[value] ?? value }));

export type IngestOutcome =
  | 'new_job'
  | 'merged_into_existing'
  | 'posting_updated'
  | 'jd_changed'
  | 'unchanged';

export interface IngestResult {
  outcome: IngestOutcome;
  jobId: string;
  postingId: string;
  companyId: string;
  identityKey: string;
  /** 公司名是第一次见到的写法，需要你确认它是不是已有公司的别名 */
  newCompanyAlias: boolean;
  fingerprintMatch?: string;
  attrs: StoredAttrs;
  coverage: { known: number; total: number; ratio: number };
  salaryConflict: boolean;
  jdVersions: number;
  notes: string[];
}

export interface IngestOptions {
  /** 你自己账本里的技术 tag，用来扩展技术词表 */
  extraTech?: string[];
}

export function ingestPosting(db: Db, p: Posting, opts: IngestOptions = {}): IngestResult {
  const notes: string[] = [];
  const company = resolveCompany(db, p.company_name);
  const parsed = parseJob({
    jdText: p.jd_text,
    companyName: p.company_name,
    salaryRaw: p.salary_raw,
    extraTech: opts.extraTech,
  });

  // 平台给的结构化薪资优先；平台没给（粘贴通道常见）才用解析结果
  const salMin = p.salary_min_yuan ?? parsed.salary.min;
  const salMax = p.salary_max_yuan ?? parsed.salary.max;
  const salMonths = p.salary_months ?? parsed.salary.months;

  const key = identityKey(company.companyId, p.title, p.city);
  const attrs: StoredAttrs = {
    ...parsed.attrs,
    ...(p.attrs as Partial<ParsedAttrs>),
    // 薪数的来源要跟着走：jobs.salary_months 存了 12 之后，就分不清
    // 「JD 明写 12 薪」和「没写，我们按 12 估的」—— 后者在打分证据里必须说明。
    salary_months_confidence:
      p.salary_months !== null && p.salary_months !== undefined
        ? 'explicit_jd'
        : parsed.salary.monthsConfidence,
  };
  const cov = coverage(attrs);

  let jobIsNew = false;
  let postingIsNew = false;
  let jdChanged = false;
  let conflict = false;
  let jobId = '';
  let postingId = '';
  let jdVersions = 0;

  db.transaction(() => {
    // ── 公司的外包信号 ──
    if (parsed.outsourcingSignals.length > 0) {
      const p2 = 1 - parsed.outsourcingSignals.reduce((a, s) => a * (1 - s.weight), 1);
      db.prepare(
        'UPDATE companies SET outsourcing_signals = ?, outsourcing_likelihood = ? WHERE id = ?',
      ).run(JSON.stringify(parsed.outsourcingSignals), Number(p2.toFixed(2)), company.companyId);
    }

    // ── 岗位身份 ──
    const existing = db.prepare('SELECT * FROM jobs WHERE identity_key = ?').get(key) as any;
    if (existing) {
      jobId = existing.id;
      conflict = salaryConflict(
        { min: existing.salary_min_yuan, max: existing.salary_max_yuan },
        { min: salMin, max: salMax },
      );
      if (conflict) {
        notes.push(
          `薪资与已有记录不一致：${existing.salary_raw ?? '?'} vs ${p.salary_raw ?? '?'}。` +
            '两条都留着，你自己看 —— 薪资不参与身份判定，正是为了避免因为写法不同而漏合。',
        );
      }
      // 合并时保留更完整的信息：已有的为空才补上
      db.prepare(
        `UPDATE jobs SET
           last_seen_at = datetime('now'),
           salary_min_yuan = COALESCE(salary_min_yuan, ?),
           salary_max_yuan = COALESCE(salary_max_yuan, ?),
           salary_months   = COALESCE(salary_months, ?),
           salary_raw      = COALESCE(salary_raw, ?),
           attrs = ?
         WHERE id = ?`,
      ).run(
        salMin, salMax, salMonths, p.salary_raw,
        JSON.stringify(mergeAttrs(JSON.parse(existing.attrs || '{}'), attrs, conflict)),
        jobId,
      );
    } else {
      jobIsNew = true;
      jobId = newId('job-');
      db.prepare(
        `INSERT INTO jobs
          (id, company_id, identity_key, title_norm, title_raw, role_family, city,
           salary_min_yuan, salary_max_yuan, salary_months, salary_raw, attrs, last_seen_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))`,
      ).run(
        jobId, company.companyId, key, normalizeTitle(p.title), p.title,
        roleFamily(p.title), p.city, salMin, salMax, salMonths, p.salary_raw,
        JSON.stringify(attrs),
      );
    }

    // ── JD 存档 ──
    // 每次采集都写 artifacts，postings 只存最新 hash。
    // 副产品：「这个岗位两周内改了 3 次 JD」本身就是个信号。
    const jd = putArtifact(db, 'jd', 'jd.md', p.jd_text);

    const prevPosting = db
      .prepare('SELECT * FROM postings WHERE platform = ? AND platform_job_id = ?')
      .get(p.platform, p.platform_job_id) as any;

    if (prevPosting) {
      postingId = prevPosting.id;
      if (prevPosting.jd_sha256 !== jd.sha256) {
        jdChanged = true;
        notes.push('JD 内容与上次采集不同，已存档新版本');
      }
      db.prepare(
        `UPDATE postings SET job_id=?, url=?, jd_sha256=?, apply_channel=?,
           collected_by=?, collected_at=datetime('now'), is_active=1 WHERE id=?`,
      ).run(jobId, p.url ?? null, jd.sha256, p.apply_channel, p.collected_by, postingId);
    } else {
      postingIsNew = true;
      postingId = newId('post-');
      db.prepare(
        `INSERT INTO postings
          (id, job_id, platform, platform_job_id, url, jd_sha256, apply_channel, collected_by)
         VALUES (?,?,?,?,?,?,?,?)`,
      ).run(
        postingId, jobId, p.platform, p.platform_job_id, p.url ?? null,
        jd.sha256, p.apply_channel, p.collected_by,
      );
    }

    const lastHist = db
      .prepare('SELECT jd_sha256 FROM posting_jd_history WHERE posting_id = ? ORDER BY id DESC LIMIT 1')
      .get(postingId) as { jd_sha256: string } | undefined;
    if (lastHist?.jd_sha256 !== jd.sha256) {
      db.prepare('INSERT INTO posting_jd_history (posting_id, jd_sha256) VALUES (?,?)').run(
        postingId, jd.sha256,
      );
    }
    jdVersions = (
      db.prepare('SELECT COUNT(*) n FROM posting_jd_history WHERE posting_id = ?').get(postingId) as any
    ).n;
  })();

  // 结论由三个独立事实合成，读起来就是它字面的意思
  const outcome: IngestOutcome = jdChanged
    ? 'jd_changed'
    : postingIsNew
      ? jobIsNew
        ? 'new_job'
        : 'merged_into_existing'
      : 'unchanged';

  if (company.isNewAlias) {
    notes.push(
      company.fingerprintMatch
        ? `公司名「${p.company_name}」按指纹归并到「${company.fingerprintMatch.canonicalName}」，请确认是否同一家`
        : `第一次见到公司「${p.company_name}」`,
    );
  }
  if (cov.ratio < 0.5) {
    notes.push(
      `只披露了 ${cov.known}/${cov.total} 个维度，打分置信度低 —— ` +
        '不是这个岗位差，是你看不清它。',
    );
  }

  return {
    outcome, jobId, postingId, companyId: company.companyId, identityKey: key,
    newCompanyAlias: company.isNewAlias,
    fingerprintMatch: company.fingerprintMatch?.canonicalName,
    attrs, coverage: cov, salaryConflict: conflict, jdVersions, notes,
  };
}

/**
 * 合并两个平台的三态字段：已知的盖过未知的，explicit 盖过 inferred。
 * 两边都 explicit 但值不同时保留旧的并标冲突 —— 这种情况值得人看一眼。
 */
function mergeAttrs(
  old: Record<string, any>,
  fresh: StoredAttrs,
  salaryConflictFlag: boolean,
): Record<string, any> {
  const rank: Record<string, number> = {
    unknown: 0, inferred: 1, user_provided: 2, explicit_jd: 3,
  };
  const out: Record<string, any> = { ...old };
  for (const [k, v] of Object.entries(fresh)) {
    if (!v || typeof v !== 'object' || !('confidence' in v)) {
      out[k] = v; // 附加字段（如 salary_months_confidence）直接覆盖
      continue;
    }
    const prev = old[k];
    if (!prev || (rank[(v as any).confidence] ?? 0) > (rank[String(prev.confidence)] ?? 0)) {
      out[k] = v;
    }
  }
  if (salaryConflictFlag) out.salary_conflict = true;
  return out;
}

// ── 粘贴入库 ───────────────────────────────────────────────────────────────

export interface PasteInput {
  url?: string;
  title?: string;
  company?: string;
  city?: string;
  salaryRaw?: string;
  /** 手动录入时人写明的招聘类型 —— 打分看它，不靠从 JD 里猜 */
  hire?: SeekingKind;
  jdText: string;
}

/**
 * 从一段粘贴的文本构造 Posting。
 *
 * 这条通道零风险、零维护、覆盖一切平台 —— 包括 BOSS。
 * 它的存在意味着：浏览器扩展做出来之前，所有平台的岗位就都能进岗位池了。
 * 手动复制一次 JD 的成本，远低于为此写一个会被反爬打断的采集器。
 */
export function pastedPosting(input: PasteInput): Posting {
  const platform = input.url ? platformFromUrl(input.url) : 'paste';
  // 粘贴没有平台 id，用内容 hash 当 id：同一份 JD 粘两次不会重复入库
  const idSeed = input.url ?? `${input.company ?? ''}|${input.title ?? ''}|${input.jdText.slice(0, 500)}`;
  return {
    platform,
    platform_job_id: sha256(idSeed).slice(0, 16),
    url: input.url,
    company_name: (input.company ?? '').trim() || '（未填写公司）',
    title: (input.title ?? '').trim() || '（未填写职位）',
    city: input.city?.trim() || null,
    salary_raw: input.salaryRaw?.trim() || null,
    salary_min_yuan: null,
    salary_max_yuan: null,
    salary_months: null,
    jd_text: input.jdText,
    apply_channel: platform === 'paste' ? 'unknown' : 'external',
    attrs: input.hire ? { hire_type: { value: input.hire, confidence: 'user_provided', source: '手动录入时写明' } } : {},
    collected_by: 'paste@1',
    collected_at: new Date().toISOString(),
  };
}

const PLATFORM_HOSTS: [RegExp, string][] = [
  [/zhipin\.com/i, 'boss'],
  [/51job\.com|jobs\.51job/i, 'job51'],
  [/liepin\.com/i, 'liepin'],
  [/zhaopin\.com/i, 'zhilian'],
  [/lagou\.com/i, 'lagou'],
  [/boards\.greenhouse\.io|greenhouse\.io/i, 'greenhouse'],
  [/jobs\.lever\.co|lever\.co/i, 'lever'],
  [/ashbyhq\.com/i, 'ashby'],
  [/mokahr\.com|moka\.cn/i, 'moka'],
  [/beisen\.com|italent\.cn/i, 'beisen'],
];

export function platformFromUrl(url: string): string {
  for (const [re, name] of PLATFORM_HOSTS) if (re.test(url)) return name;
  try {
    return new URL(url).hostname.replace(/^www\./, '') || 'paste';
  } catch {
    return 'paste';
  }
}

/**
 * 用当前解析器重新推导已入库岗位的三态字段。
 *
 * attrs 是入库那一刻解析出来的，改了解析器不会自动回灌 ——
 * 于是修完一个解析 bug，库里的旧岗位还带着错的技术栈、错的引文。
 * 这个函数之于解析器，等同于 `score --force` 之于 rubric。
 *
 * 能这么做的前提是 JD 全文被存档了：attrs 是派生数据，随时可以重算。
 */
export function reparseJobs(
  db: Db,
  opts: { extraTech?: string[]; jobId?: string } = {},
): { scanned: number; changed: number; noJd: number } {
  const rows = db
    .prepare(
      `SELECT j.id, j.attrs, j.salary_raw, c.canonical_name AS company,
              (SELECT p.jd_sha256 FROM postings p WHERE p.job_id = j.id
               ORDER BY p.collected_at DESC LIMIT 1) AS jdSha
       FROM jobs j JOIN companies c ON c.id = j.company_id
       ${opts.jobId ? 'WHERE j.id = ?' : ''}`,
    )
    .all(...(opts.jobId ? [opts.jobId] : [])) as any[];

  let changed = 0;
  let noJd = 0;
  const upd = db.prepare('UPDATE jobs SET attrs = ? WHERE id = ?');

  db.transaction(() => {
    for (const r of rows) {
      if (!r.jdSha) {
        noJd += 1;
        continue;
      }
      let jdText: string;
      try {
        jdText = readArtifact(r.jdSha, 'jd.md').toString('utf8');
      } catch {
        noJd += 1; // 存档丢了就跳过，保留旧值总比清空强
        continue;
      }
      const parsed = parseJob({
        jdText,
        companyName: r.company,
        salaryRaw: r.salary_raw,
        extraTech: opts.extraTech,
      });
      const old = JSON.parse(r.attrs || '{}');
      const next: StoredAttrs = {
        ...parsed.attrs,
        salary_months_confidence: old.salary_months_confidence ?? parsed.salary.monthsConfidence,
        ...(old.salary_conflict ? { salary_conflict: true } : {}),
      };
      const nextJson = JSON.stringify(next);
      if (nextJson !== r.attrs) {
        upd.run(nextJson, r.id);
        changed += 1;
      }
    }
  })();

  return { scanned: rows.length, changed, noJd };
}
