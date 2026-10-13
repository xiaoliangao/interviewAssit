import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  APPLY_EDUCATION_FIELDS, APPLY_PROFILE_FIELDS, Claim, Profile, REQUIRED_PROFILE_FIELDS, ReposFile, Rubric,
} from '@assit/contract';
import type { ZodError } from 'zod';
import { loadRawClaims, loadRawProfile, loadRawRepos, type FactBase } from './load.js';
import { paths } from '../util/paths.js';
import { readLocalFields } from './local-fields.js';

export type Severity = 'error' | 'warn' | 'info';

export interface Finding {
  severity: Severity;
  file: string;
  where?: string;
  message: string;
  hint?: string;
}

export interface ValidateResult {
  ok: boolean;
  findings: Finding[];
  facts?: FactBase;
}

function zodFindings(file: string, err: ZodError): Finding[] {
  return err.issues.map((i) => ({
    severity: 'error' as const,
    file,
    where: i.path.join('.') || '(root)',
    message: i.message,
  }));
}

/**
 * `assit init` 生成的模板值。
 *
 * 没有这条检查的话，未编辑的模板会校验「通过」，然后你在凌晨一点生成一份
 * 写着「张三 / 13800000000」的简历投出去。这种事真的会发生。
 */
/** 校验结果直接上屏，不报字段键名 */
const FIELD_NAME: Record<string, string> = {
  'name.zh': '中文姓名', 'name.en': '英文姓名', phone: '手机', email: '邮箱', github: 'GitHub',
  'id.type': '证件类型', 'id.number': '证件号码',
};

const EDU_FIELD_NAME: Record<(typeof APPLY_EDUCATION_FIELDS)[number], string> = {
  school: '学校', degree: '学历', major: '专业', college: '学院', start_at: '入学时间', end_at: '毕业时间', study_mode: '学习形式',
};

const TEMPLATE_VALUES: Record<string, string[]> = {
  'name.zh': ['张三'],
  'name.en': ['San Zhang'],
  phone: ['13800000000'],
  email: ['you@example.com'],
  github: ['https://github.com/yourname'],
};
const TEMPLATE_CLAIM_IDS = ['claim-example-001'];
const TEMPLATE_COMPANIES = ['杭州某某科技有限公司', '某某大学'];

/**
 * rubric 里的模板值。
 *
 * 和 profile 的模板检测是同一个道理，但后果不同：profile 的模板值会印在简历上，
 * rubric 的模板值会悄悄地把分数算成别人的。一份按「5 年 Go / 月薪 45k / 杭州上海」
 * 算出来的 82 分，对一个 2 年前端来说毫无意义 —— 而界面上它看起来和真分数一模一样。
 */
const TEMPLATE_RUBRIC: { path: string; label: string; value: unknown; hint: string }[] = [
  { path: 'profile.stack', label: '技术栈', value: ['go', 'redis', 'mysql', 'kubernetes', 'kafka', 'docker', 'linux'],
    hint: '请填写能经得起追问的技术栈' },
  { path: 'profile.cities', label: '城市', value: ['杭州', '上海'], hint: '请改为你考虑的城市' },
  { path: 'profile.target_roles', label: '目标职能', value: ['backend', 'sre', 'architect', 'swe', 'fullstack'],
    hint: '请改为你要投递的职能方向，避免无关岗位得到高分' },
];

function monthsSince(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null;
  const d = new Date(iso.length === 7 ? `${iso}-01` : iso);
  if (Number.isNaN(d.getTime())) return null;
  return (now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24 * 30.44);
}

export interface ValidateOptions {
  /** 超过这个月数未 last_verified 的「已确认」主张，提示应转「已过期」 */
  staleMonths?: number;
  now?: Date;
}

/**
 * 事实库校验。移植 ASu-skills 的 validate_claim_ledger.py 的逻辑，
 * 加上本项目的扩展（code_evidence / visibility / 证书 expires_at）。
 *
 * 分级的用意：error 拦住流程，warn 是「你该处理但不拦你投简历」。
 * 全做成 error 的结果是你会加 --force，然后 --force 变成默认习惯。
 */
export function validateFacts(opts: ValidateOptions = {}): ValidateResult {
  const now = opts.now ?? new Date();
  const staleMonths = opts.staleMonths ?? 12;
  const findings: Finding[] = [];

  // ---------- profile ----------
  const rawProfile = loadRawProfile();
  let profile: Profile | undefined;
  if (!rawProfile) {
    findings.push({
      severity: 'error',
      file: 'facts/profile.yaml',
      message: '尚未创建个人资料',
      hint: '请先创建个人资料',
    });
  } else {
    const r = Profile.safeParse(rawProfile.raw);
    if (!r.success) findings.push(...zodFindings(rawProfile.relative, r.error));
    else {
      profile = r.data;
      for (const k of REQUIRED_PROFILE_FIELDS) {
        if (!profile.fields[k]?.trim()) {
          findings.push({
            severity: 'error',
            file: rawProfile.relative,
            where: `fields.${k}`,
            message: `未填写${FIELD_NAME[k] ?? k}`,
          });
        }
      }
      findings.push(...applyFindings(profile, rawProfile.relative));
      for (const [key, values] of Object.entries(TEMPLATE_VALUES)) {
        const v = profile.fields[key];
        if (v && values.includes(v)) {
          findings.push({
            severity: 'error',
            file: rawProfile.relative,
            where: `fields.${key}`,
            message: `${FIELD_NAME[key] ?? key}仍是示例值：${v}`,
            hint: '请改为你自己的信息，它会出现在简历和网申表单上',
          });
        }
      }
      for (const [i, e] of profile.records.employment.entries()) {
        if (TEMPLATE_COMPANIES.includes(e.company)) {
          findings.push({
            severity: 'error',
            file: rawProfile.relative,
            where: `records.employment[${i}].company`,
            message: `公司名仍是示例值：${e.company}`,
          });
        }
      }
      for (const [i, e] of profile.records.education.entries()) {
        if (TEMPLATE_COMPANIES.includes(e.school)) {
          findings.push({
            severity: 'error',
            file: rawProfile.relative,
            where: `records.education[${i}].school`,
            message: `学校名仍是示例值：${e.school}`,
          });
        }
      }

      // 证书有效期：过期的不允许进简历与表单，所以这里必须先喊出来
      for (const [i, c] of profile.records.certificate.entries()) {
        if (c.expires_at && monthsSince(c.expires_at, now)! > 0) {
          findings.push({
            severity: 'warn',
            file: rawProfile.relative,
            where: `records.certificate[${i}]`,
            message: `证书已过期（${c.expires_at}）：${c.name}`,
            hint: '过期证书不会出现在简历上。续期后请更新有效期，或删除该证书',
          });
        }
      }
      for (const [i, e] of profile.records.employment.entries()) {
        if (e.end_at && e.start_at > e.end_at) {
          findings.push({
            severity: 'error',
            file: rawProfile.relative,
            where: `records.employment[${i}]`,
            message: `开始时间晚于结束时间：${e.start_at} → ${e.end_at}`,
          });
        }
        if (e.is_current && e.end_at) {
          findings.push({
            severity: 'error',
            file: rawProfile.relative,
            where: `records.employment[${i}]`,
            message: `${e.company}：标记为在职，但填写了结束时间`,
          });
        }
      }
      for (const [i, e] of profile.records.education.entries()) {
        if (e.end_at && e.start_at > e.end_at) {
          findings.push({
            severity: 'error',
            file: rawProfile.relative,
            where: `records.education[${i}]`,
            message: `开始时间晚于结束时间：${e.start_at} → ${e.end_at}`,
          });
        }
      }
    }
  }

  // ---------- claims ----------
  const claims: Claim[] = [];
  const claimSource = new Map<string, string>();
  const seen = new Map<string, string>();
  for (const rf of loadRawClaims()) {
    const r = Claim.safeParse(rf.raw);
    if (!r.success) {
      findings.push(...zodFindings(rf.relative, r.error));
      continue;
    }
    const c = r.data;
    const prev = seen.get(c.id);
    if (prev) {
      findings.push({
        severity: 'error',
        file: rf.relative,
        where: 'id',
        message: `经历要点 ID 重复：${c.id}（另见 ${prev}）`,
      });
      continue;
    }
    seen.set(c.id, rf.relative);
    claimSource.set(c.id, rf.path);
    claims.push(c);

    if (TEMPLATE_CLAIM_IDS.includes(c.id)) {
      findings.push({
        severity: 'warn',
        file: rf.relative,
        where: 'id',
        message: `${c.id} 是示例经历要点`,
        hint: '请改为你自己的经历，或删除',
      });
    }

    // ---- 语义检查：这些是 schema 表达不了的，但恰恰是最容易出事的地方 ----

    if (c.verification_status === '已确认' && !c.last_verified) {
      findings.push({
        severity: 'error',
        file: rf.relative,
        where: 'last_verified',
        message: `${c.id}：已确认，但没有核实日期`,
        hint: '请填写最近一次核实的日期',
      });
    }

    const age = monthsSince(c.last_verified, now);
    if (c.verification_status === '已确认' && age !== null && age > staleMonths) {
      findings.push({
        severity: 'warn',
        file: rf.relative,
        where: 'last_verified',
        message: `${c.id}：已 ${Math.floor(age)} 个月未核实`,
        hint: '年级、论文状态、Star 数等信息会变化。请重新核实，或标记为「已过期」',
      });
    }

    if (c.boundary.trim().length < 8) {
      findings.push({
        severity: 'warn',
        file: rf.relative,
        where: 'boundary',
        message: `${c.id}：「个人贡献」过短，看不出哪些是你做的`,
        hint: '面试中常被追问「具体你做了什么」，答案应写在这里',
      });
    }

    const ce = c.code_evidence;
    if (ce) {
      if (ce.visibility !== c.visibility) {
        findings.push({
          severity: 'error',
          file: rf.relative,
          where: 'code_evidence.visibility',
          message: `${c.id}：代码证据的可见范围（${ce.visibility}）与经历要点（${c.visibility}）不一致`,
          hint: '请统一两处的可见范围',
        });
      }
      if (ce.commits.length === 0 && ce.prs.length === 0) {
        findings.push({
          severity: 'warn',
          file: rf.relative,
          where: 'code_evidence',
          message: `${c.id}：代码证据中没有 commit 或 PR`,
          hint: '项目追问依赖这些记录生成题目',
        });
      }
    }

    if (c.verification_status !== '不采用' && !c.candidate_wording) {
      findings.push({
        severity: 'info',
        file: rf.relative,
        where: 'candidate_wording',
        message: `${c.id}：没有简历措辞，生成简历时将使用原始事实`,
      });
    }

    for (const [i, m] of c.metrics.entries()) {
      if (m.status === '已确认' && m.after === null) {
        findings.push({
          severity: 'error',
          file: rf.relative,
          where: `metrics[${i}]`,
          message: `${c.id}：指标「${m.name}」已确认，但没有结果值`,
        });
      }
    }

    if (c.interview_details && Object.keys(c.interview_details).length === 0) {
      findings.push({
        severity: 'info',
        file: rf.relative,
        where: 'interview_details',
        message: `${c.id}：没有追问素材（决策 / 难点 / 验证 / 结果）`,
        hint: '建议在写简历时补充',
      });
    }
  }

  if (claims.length === 0) {
    findings.push({
      severity: 'warn',
      file: 'facts/claims/',
      message: '还没有经历要点，无法生成简历',
      hint: '请先添加 2–3 条经历要点，或从代码仓库生成',
    });
  }

  // ---------- repos ----------
  let repos: ReposFile = { repos: [] };
  const rawRepos = loadRawRepos();
  if (rawRepos) {
    const r = ReposFile.safeParse(rawRepos.raw);
    if (!r.success) findings.push(...zodFindings(rawRepos.relative, r.error));
    else {
      repos = r.data;
      for (const [i, rp] of repos.repos.entries()) {
        if (!fs.existsSync(rp.local_path)) {
          findings.push({
            severity: 'warn',
            file: rawRepos.relative,
            where: `repos[${i}].local_path`,
            message: `本地路径不存在：${rp.local_path}`,
          });
        }
      }
    }
  }

  // ---------- rubric ----------
  //
  // 以前这里什么都不查，后果是：rubric 文件和契约漂移之后，
  // 所有岗位静默地打不出分，而 `assit validate` 说「通过」。
  // 唯一的线索是界面角落一个横幅 —— 一个你会看一眼然后忘掉的横幅。
  //
  // 但 rubric 坏掉不该拦住简历生成：打分和简历是两件独立的事，
  // 你没配打分规则照样该能从事实库产出一份简历。所以 `facts` 能不能用
  // 只看事实库自己，rubric 的问题进 findings、进退出码，不进这道闸。
  const factsOk = !findings.some((f) => f.severity === 'error');
  findings.push(...validateRubricFile());

  return {
    ok: !findings.some((f) => f.severity === 'error'),
    findings,
    facts: factsOk && profile ? { profile, claims, claimSource, repos } : undefined,
  };
}

/**
 * 网申必填、简历用不着的那几项（`APPLY_PROFILE_FIELDS`）：空着只提醒，不拦生成简历。
 *
 * 证件号码存在本机密钥文件里、不在 profile.yaml，所以这里并上本机那几项再看 —— 只看 yaml 的话
 * 填好了证件号码也永远提醒「未填写」
 */
function applyFindings(profile: Profile, file: string): Finding[] {
  const out: Finding[] = [];
  const fields = { ...profile.fields, ...readLocalFields() };
  const missing = APPLY_PROFILE_FIELDS.filter((k) => !fields[k]?.trim());
  for (const k of missing) {
    out.push({ severity: 'warn', file, where: `fields.${k}`, message: `未填写${FIELD_NAME[k] ?? k}`, hint: '网申表单通常必填' });
  }
  const edu = profile.records.education;
  if (edu.length === 0) {
    out.push({ severity: 'warn', file, where: 'records.education', message: '没有教育经历', hint: '网申表单通常必填' });
  }
  for (const [i, e] of edu.entries()) {
    const gaps = APPLY_EDUCATION_FIELDS.filter((k) => {
      const v = e[k];
      return v === undefined || v === null || (typeof v === 'string' && !v.trim());
    });
    if (gaps.length === 0) continue;
    out.push({
      severity: 'warn', file, where: `records.education[${i}]`,
      message: `${e.school || `第 ${i + 1} 条教育经历`}：未填写${gaps.map((k) => EDU_FIELD_NAME[k]).join('、')}`,
      hint: '网申表单通常必填',
    });
  }
  return out;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 校验 rubric：能不能解析 + 是不是还留着模板值。
 *
 * 刻意不 import scoring/rubric.ts 的 loadRubric —— 那个函数解析失败就抛，
 * 而这里要的是把问题变成一条 finding，和档案的问题排在同一张清单上。
 * 一个人能记住的只有一张清单。
 */
export function validateRubricFile(): Finding[] {
  const dir = paths.rubricDir;
  const out: Finding[] = [];
  // 「还没配打分规则」是一个合法的早期状态（M0 就没有打分），所以是 warn。
  // 「配了但是坏的」才是 error —— 那会让所有岗位静默地没有分数。
  if (!fs.existsSync(dir)) {
    return [{ severity: 'warn', file: 'facts/rubric/', message: '尚未设置求职偏好，岗位不会评分', hint: '请在「个人资料」中设置求职偏好' }];
  }
  const files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort();
  if (files.length === 0) {
    return [{ severity: 'warn', file: 'facts/rubric/', message: '尚未设置求职偏好，岗位不会评分', hint: '请在「个人资料」中设置求职偏好' }];
  }
  const name = files[files.length - 1]!;
  const rel = `facts/rubric/${name}`;
  let raw: unknown;
  try {
    raw = YAML.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  } catch (e) {
    return [{ severity: 'error', file: rel, message: `求职偏好文件格式错误：${(e as Error).message}` }];
  }
  const r = Rubric.safeParse(raw);
  if (!r.success) {
    out.push(...zodFindings(rel, r.error));
    out.push({
      severity: 'error',
      file: rel,
      message: '求职偏好无法读取，所有岗位都无法评分',
      hint: '可能是旧版本的格式。请备份后重新创建',
    });
    return out;
  }

  const rub = r.data as unknown as Record<string, any>;
  for (const t of TEMPLATE_RUBRIC) {
    const [a, b] = t.path.split('.');
    if (sameValue(rub[a!]?.[b!], t.value)) {
      out.push({
        severity: 'warn',
        file: rel,
        where: t.path,
        message: `求职偏好中的${t.label}仍是示例值`,
        hint: t.hint,
      });
    }
  }
  if (Object.keys(r.data.weights).length === 0) {
    out.push({ severity: 'warn', file: rel, where: 'weights', message: '评分权重为空，将使用默认权重' });
  }
  return out;
}

/** 报错里说「哪一份」用界面上的名字，不用文件路径 */
function findingOwner(file: string): string {
  const m = /^facts\/claims\/(.+?)\.(?:json|ya?ml)$/.exec(file);
  if (m) return `经历要点 ${m[1]}`;
  if (file.startsWith('facts/claims')) return '经历要点';
  if (file.startsWith('facts/repos')) return '代码仓库';
  if (file.startsWith('facts/rubric')) return '求职偏好';
  return '个人资料';
}

export function loadFactsOrThrow(opts?: ValidateOptions): FactBase {
  const r = validateFacts(opts);
  // 只看 facts：rubric 的问题不该拦住简历生成
  if (!r.facts) {
    const errs = r.findings.filter(
      (f) => f.severity === 'error' && !f.file.startsWith('facts/rubric'),
    );
    // 这句会原样上屏（生成简历、网申、BOSS 文案都从这里读）：不提命令、不提文件路径
    throw new Error(
      `无法读取个人资料：有 ${errs.length} 处需要修改。\n` +
        errs.slice(0, 5).map((e) => `  ${findingOwner(e.file)}${e.where ? `（${e.where}）` : ''}：${e.message}`).join('\n'),
    );
  }
  return r.facts;
}

export function factsExist(): boolean {
  return fs.existsSync(paths.profile);
}

/**
 * 只读 repos.yaml，不要求档案完整。
 *
 * 扫仓库这件事在你填完档案之前就该能做 —— 事实上顺序常常是反的：
 * 先扫出候选主张，才想起来去补档案。
 */
export function loadReposOnly(): ReposFile {
  const raw = loadRawRepos();
  if (!raw) return { repos: [] };
  const r = ReposFile.safeParse(raw.raw);
  if (!r.success) {
    throw new Error(
      `facts/repos.yaml 格式有问题：\n` +
        r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'),
    );
  }
  return r.data;
}
