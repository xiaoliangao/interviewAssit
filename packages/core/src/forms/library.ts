import type { Profile } from '@assit/contract';

/**
 * 网申资料库（2026-10-05）：把个人资料摊成一条一条带编号的值，给助手填表用。
 *
 * 用户的原话：「大多数的网申需要的资料很大部分都是一致的，所以需要可以直接根据预设的信息完成填写」。
 * 模型的活只有一件 —— 看着表单说「这一格填哪一条」；**值永远由这里照原样给出**，模型写不进一个字。
 * 所以这里还管着值落到页面上时的那几步确定性的变换：日期写成页面要的格式、在选项里找对上的那一项、
 * 判断模型点名的选项和资料是不是一回事。这些都不交给模型。
 */

export type LibKind = 'basic' | 'edu' | 'work' | 'intern' | 'project' | 'cert' | 'lang' | 'award' | 'answer' | 'pref';

export interface LibItem {
  /** 编号：phone / edu1.school / intern1.company / ans3 / pref.intern_days */
  key: string;
  /** 这一条归哪一组（给模型看的抬头）：基本信息 / 教育经历 1（硕士 · 浙江大学） */
  group: string;
  label: string;
  /** 照原样的值。日期是 YYYY-MM 或 YYYY-MM-DD，在职 / 在做的结束时间是「至今」 */
  value: string;
  kind: LibKind;
  date?: boolean;
  /** 值不给模型看：手机号、邮箱、证件号这类。编号照样能用 —— 认「手机号码」这一格不需要知道号码 */
  secret?: boolean;
  /** 长文本（自我评价、工作内容）：给模型看开头几个字 */
  long?: boolean;
  /** 你预先做好的决定（期望薪资、到岗时间、每周几天…）：照填，但结果里单独列出来让你核对 */
  decision?: boolean;
  /** 分几段选的：籍贯「浙江 杭州」在级联里是两下，期望城市在多选里是几下 */
  parts?: string[];
  /** 关于你本人的（姓名、手机、邮箱…）：不能填进问别人的那一格（紧急联系人、推荐人） */
  personal?: boolean;
  /** 是 / 否 */
  bool?: boolean;
  /** 关于别人的（紧急联系人）：只能填进问别人的那一格 */
  others?: boolean;
}

/** 档案里认得的标量字段：给模型看的名字、是不是不显示值、是不是地名（级联按段选） */
const BASIC: Record<string, { label: string; secret?: boolean; place?: boolean; date?: boolean; others?: boolean }> = {
  'name.zh': { label: '姓名' },
  'name.en': { label: '英文名 / 拼音' },
  gender: { label: '性别' },
  birth: { label: '出生年月', date: true },
  phone: { label: '手机', secret: true },
  email: { label: '邮箱', secret: true },
  wechat: { label: '微信号', secret: true },
  qq: { label: 'QQ 号', secret: true },
  'id.type': { label: '证件类型' },
  'id.number': { label: '证件号码', secret: true },
  // 紧急联系人（腾讯校招必填）：是别人的信息，名字和电话都不给模型看
  'emergency.name': { label: '紧急联系人姓名', secret: true, others: true },
  'emergency.relation': { label: '紧急联系人与本人关系', others: true },
  'emergency.phone': { label: '紧急联系人电话', secret: true, others: true },
  political: { label: '政治面貌' },
  ethnicity: { label: '民族' },
  marital: { label: '婚姻状况' },
  city: { label: '现居城市', place: true },
  hometown: { label: '籍贯', place: true },
  hukou: { label: '户口所在地', place: true },
  github: { label: 'GitHub' },
  linkedin: { label: 'LinkedIn' },
  website: { label: '个人主页' },
};

/**
 * 社交账号：网申的「社交平台」是个下拉框（GitHub / LinkedIn / 个人网站…），后面跟一格链接（2026-10-05 字节）。
 * 平台名从你填的是哪一格来，不从网址猜
 */
const SOCIAL: [string, string][] = [['github', 'GitHub'], ['linkedin', 'LinkedIn'], ['website', '个人网站']];

/** 自己加的字段里，名字像证件号、银行卡的也不给模型看值 */
const SECRET_KEY = /id|身份证|证件|passport|护照|bank|银行|卡号|card|qq|password|密码/i;

const DEGREE_TITLE: Record<string, string> = { 本科: '学士', 硕士: '硕士', 博士: '博士' };

const yes = (b: boolean): string => (b ? '是' : '否');

const LONG = 60;

/** 级联、多选按段：「浙江 杭州」「浙江/杭州」「浙江-杭州」都拆成两段 */
function splitPlace(v: string): string[] | undefined {
  const parts = v.split(/[\s/／,，、\-–>＞]+/).map((x) => x.trim()).filter(Boolean);
  return parts.length > 1 ? parts : undefined;
}

/** 这一题算不算决策题：写在网申常答里的期望薪资、到岗时间这类，填了要单独列出来 */
const DECISION_Q = /期望|薪[资酬]|待遇|到岗|入职|实习(天数|时长|周期)|每周|调剂|服从|出差|加班|异地|外派|城市|签证/;

/**
 * `cities`：求职偏好（评分用的那份）里的意向城市。期望城市以它为准、不在偏好里另存一份 ——
 * 存两份就会出现「搜的是杭州、网申填的是上海」；偏好里明写了 expected_cities 的照偏好
 */
export function buildLibrary(profile: Profile, opts: { cities?: string[]; now?: Date } = {}): LibItem[] {
  const now = opts.now ?? new Date();
  const out: LibItem[] = [];
  const add = (it: LibItem): void => {
    if (it.value.trim() !== '') out.push(it);
  };

  // ── 基本信息 ──
  for (const [k, v] of Object.entries(profile.fields)) {
    if (k.endsWith('.en') && k !== 'name.en') continue;
    const meta = BASIC[k];
    add({
      key: k, group: meta?.others ? '紧急联系人' : '基本信息', label: meta?.label ?? k, value: String(v), kind: 'basic',
      personal: !meta?.others, others: meta?.others,
      // 认得的字段按表里写的来（「证件类型」名字里有 id，可它不是秘密）；自己加的看名字
      secret: meta ? Boolean(meta.secret) : SECRET_KEY.test(k),
      date: meta?.date,
      parts: meta?.place ? splitPlace(String(v)) : undefined,
    });
  }

  // 姓、名分开问的（英文表几乎都是 First / Last Name，国内也有「姓」「名」两格）：从全名拆。拆不准的不拆 ——
  // 英文名哪段是姓，只在认得中文姓的拼音、或者有一段全大写时才判（「Liang Yang」和「Yang Liang」从字面上分不出来）
  const has = (k: string): boolean => Boolean(profile.fields[k]);
  const zhName = profile.fields['name.zh'] ? String(profile.fields['name.zh']) : '';
  const zh = zhName ? splitZhName(zhName) : null;
  if (zh && !has('name.family')) {
    add({ key: 'name.family', group: '基本信息', label: '姓', value: zh.family, kind: 'basic', personal: true });
    add({ key: 'name.given', group: '基本信息', label: '名', value: zh.given, kind: 'basic', personal: true });
  }
  const en = profile.fields['name.en'] ? splitEnName(String(profile.fields['name.en']), zh?.family) : null;
  if (en && !has('name.en_first')) {
    add({ key: 'name.en_first', group: '基本信息', label: '英文名（First Name）', value: en.first, kind: 'basic', personal: true });
    add({ key: 'name.en_last', group: '基本信息', label: '英文姓（Last Name）', value: en.last, kind: 'basic', personal: true });
  }
  // 现居城市在内地：国家就是中国（英文表的「Country」、手机号的国家区号）；城市再给一份英文名，英文表的地点框要它
  const city = profile.fields.city ? String(profile.fields.city) : '';
  const path = city ? regionPath(city) : null;
  if (path && !OUTSIDE_MAINLAND.has(path[1]!) && !has('country')) {
    add({ key: 'country', group: '基本信息', label: '国家 / 地区', value: '中国', kind: 'basic', personal: true });
  }
  if (path && CITY_EN[path[2]!] && !has('city.en')) {
    add({ key: 'city.en', group: '基本信息', label: '现居城市（英文）', value: CITY_EN[path[2]!]!, kind: 'basic', personal: true });
  }
  // 手机区号：腾讯校招把区号单独做成一格（「如您是中国大陆籍，建议使用 +86」）。只认内地 11 位手机号，别的不猜
  const phone = profile.fields.phone ? String(profile.fields.phone).replace(/[\s-]/g, '') : '';
  if (/^(\+?86)?1[3-9]\d{9}$/.test(phone) && !has('phone.area_code')) {
    add({ key: 'phone.area_code', group: '基本信息', label: '手机区号', value: '+86', kind: 'basic', personal: true });
  }
  let social = 0;
  for (const [k, platform] of SOCIAL) {
    const url = profile.fields[k] ? String(profile.fields[k]).trim() : '';
    if (!url) continue;
    social++;
    const group = `社交账号 ${social}（${platform}）`;
    add({ key: `social${social}.platform`, group, label: '社交平台', value: platform, kind: 'basic', personal: true });
    add({ key: `social${social}.url`, group, label: '链接', value: url, kind: 'basic', personal: true });
  }

  // ── 教育经历 ──
  profile.records.education.forEach((e, i) => {
    const n = i + 1;
    const group = `教育经历 ${n}（${e.degree} · ${e.school}）`;
    const k = (s: string): string => `edu${n}.${s}`;
    add({ key: k('school'), group, label: '学校', value: e.school, kind: 'edu' });
    add({ key: k('degree'), group, label: '学历', value: e.degree, kind: 'edu' });
    if (DEGREE_TITLE[e.degree]) add({ key: k('degree_title'), group, label: '学位', value: DEGREE_TITLE[e.degree]!, kind: 'edu' });
    add({ key: k('major'), group, label: '专业', value: e.major, kind: 'edu' });
    if (e.college) add({ key: k('college'), group, label: '学院 / 院系', value: e.college, kind: 'edu' });
    add({ key: k('start'), group, label: '入学时间', value: e.start_at, kind: 'edu', date: true });
    if (e.end_at) add({ key: k('end'), group, label: '毕业时间', value: e.end_at, kind: 'edu', date: true });
    if (e.is_statutory !== undefined) add({ key: k('statutory'), group, label: '是否统招', value: yes(e.is_statutory), kind: 'edu', bool: true });
    if (e.study_mode) add({ key: k('study_mode'), group, label: '学习形式', value: e.study_mode, kind: 'edu' });
    // 字节的「学历类型」把两项并成一格（海外及港澳台 / 统招全日制 / 统招非全日制 / 自考 / 其他，2026-10-14）：
    // 两项都写了才拼，缺一项就是不知道，不猜
    if (e.is_statutory !== undefined && e.study_mode) {
      add({ key: k('enroll_type'), group, label: '学历类型', value: `${e.is_statutory ? '统招' : '非统招'}${e.study_mode}`, kind: 'edu' });
    }
    if (e.gpa) add({ key: k('gpa'), group, label: 'GPA', value: e.gpa, kind: 'edu' });
    // 「3.6/4.0」拆成成绩和满分：腾讯校招是两格（GPA、GPA 基准）
    const gpa = e.gpa ? /^\s*(\d+(?:\.\d+)?)\s*[/／]\s*(\d+(?:\.\d+)?)\s*$/.exec(e.gpa) : null;
    if (gpa) {
      add({ key: k('gpa_score'), group, label: 'GPA 成绩', value: gpa[1]!, kind: 'edu' });
      add({ key: k('gpa_base'), group, label: 'GPA 满分', value: gpa[2]!, kind: 'edu' });
    }
    if (e.rank) add({ key: k('rank'), group, label: '专业排名', value: e.rank, kind: 'edu' });
    if (e.courses) add({ key: k('courses'), group, label: '主修课程', value: e.courses, kind: 'edu', long: e.courses.length > LONG });
    if (e.research) add({ key: k('research'), group, label: '研究方向 / 领域方向', value: e.research, kind: 'edu', long: e.research.length > LONG });
    if (e.lab) add({ key: k('lab'), group, label: '实验室', value: e.lab, kind: 'edu' });
    if (e.advisor) add({ key: k('advisor'), group, label: '导师', value: e.advisor, kind: 'edu' });
    if (e.papers) add({ key: k('papers'), group, label: '论文', value: e.papers, kind: 'edu', long: e.papers.length > LONG });
  });

  // ── 实习 / 工作：表单几乎都分两栏问，编号也分开 ──
  const counter = { 实习: 0, 工作: 0 };
  for (const e of profile.records.employment) {
    const intern = e.kind === '实习';
    const n = ++counter[e.kind];
    const prefix = intern ? 'intern' : 'work';
    const group = `${intern ? '实习' : '工作'}经历 ${n}（${e.company} · ${e.title}）`;
    const k = (s: string): string => `${prefix}${n}.${s}`;
    const kind: LibKind = intern ? 'intern' : 'work';
    add({ key: k('company'), group, label: '公司', value: e.company, kind });
    add({ key: k('title'), group, label: '职位', value: e.title, kind });
    if (e.department) add({ key: k('department'), group, label: '部门', value: e.department, kind });
    if (e.city) add({ key: k('city'), group, label: '城市', value: e.city, kind });
    add({ key: k('start'), group, label: '开始时间', value: e.start_at, kind, date: true });
    if (e.is_current) {
      add({ key: k('end'), group, label: '结束时间', value: '至今', kind, date: true });
      add({ key: k('current'), group, label: '至今（在职）', value: '至今', kind });
    } else if (e.end_at) {
      add({ key: k('end'), group, label: '结束时间', value: e.end_at, kind, date: true });
    }
    if (e.description) add({ key: k('description'), group, label: '工作内容', value: e.description, kind, long: e.description.length > LONG });
    if (e.leaving_reason) add({ key: k('leaving_reason'), group, label: '离职原因', value: e.leaving_reason, kind });
  }

  // ── 项目 ──
  profile.records.project.forEach((p, i) => {
    const n = i + 1;
    const group = `项目经历 ${n}（${p.name}）`;
    const k = (s: string): string => `proj${n}.${s}`;
    add({ key: k('name'), group, label: '项目名称', value: p.name, kind: 'project' });
    if (p.role) add({ key: k('role'), group, label: '角色', value: p.role, kind: 'project' });
    if (p.start_at) {
      add({ key: k('start'), group, label: '开始时间', value: p.start_at, kind: 'project', date: true });
      add({ key: k('end'), group, label: '结束时间', value: p.end_at ?? '至今', kind: 'project', date: true });
    }
    if (p.description) add({ key: k('description'), group, label: '项目描述', value: p.description, kind: 'project', long: p.description.length > LONG });
    if (p.link) add({ key: k('link'), group, label: '链接', value: p.link, kind: 'project' });
  });

  // ── 证书（过期的不进表单，DESIGN §13.7）、语言、获奖 ──
  const today = now.toISOString().slice(0, 7);
  profile.records.certificate.filter((c) => !c.expires_at || c.expires_at.slice(0, 7) >= today).forEach((c, i) => {
    const n = i + 1;
    const group = `证书 ${n}（${c.name}）`;
    add({ key: `cert${n}.name`, group, label: '证书名称', value: c.name, kind: 'cert' });
    if (c.issuer) add({ key: `cert${n}.issuer`, group, label: '颁发机构', value: c.issuer, kind: 'cert' });
    add({ key: `cert${n}.issued`, group, label: '取得时间', value: c.issued_at, kind: 'cert', date: true });
    if (c.credential_id) add({ key: `cert${n}.credential_id`, group, label: '证书编号', value: c.credential_id, kind: 'cert' });
  });
  profile.records.language.forEach((l, i) => {
    const n = i + 1;
    const group = `语言 ${n}（${l.language}）`;
    add({ key: `lang${n}.language`, group, label: '语种', value: l.language, kind: 'lang' });
    if (l.level) add({ key: `lang${n}.level`, group, label: '掌握程度', value: l.level, kind: 'lang' });
    if (l.exam) add({ key: `lang${n}.exam`, group, label: '考试 / 等级', value: l.exam, kind: 'lang' });
    if (l.score) add({ key: `lang${n}.score`, group, label: '成绩', value: l.score, kind: 'lang' });
    if (l.issued_at) add({ key: `lang${n}.issued`, group, label: '取得时间', value: l.issued_at, kind: 'lang', date: true });
  });
  profile.records.award.forEach((a, i) => {
    const n = i + 1;
    const group = `获奖 ${n}（${a.name}）`;
    add({ key: `award${n}.name`, group, label: '奖项名称', value: a.name, kind: 'award' });
    if (a.level) add({ key: `award${n}.level`, group, label: '级别', value: a.level, kind: 'award' });
    if (a.issuer) add({ key: `award${n}.issuer`, group, label: '颁发方', value: a.issuer, kind: 'award' });
    add({ key: `award${n}.issued`, group, label: '获奖时间', value: a.issued_at, kind: 'award', date: true });
    if (a.description) add({ key: `award${n}.description`, group, label: '描述', value: a.description, kind: 'award', long: a.description.length > LONG });
  });

  // ── 网申常答：你写好的回答，原样填 ──
  profile.answers.forEach((x, i) => {
    add({
      key: `ans${i + 1}`, group: '网申常答', label: x.q.trim(), value: x.a, kind: 'answer',
      long: x.a.length > LONG, decision: DECISION_Q.test(x.q),
    });
  });

  // ── 求职偏好：预先做好的决定 ──
  const p = profile.preferences;
  const pref = (key: string, label: string, value: string | undefined, extra: Partial<LibItem> = {}): void => {
    if (value !== undefined) add({ key: `pref.${key}`, group: '求职偏好', label, value, kind: 'pref', decision: true, ...extra });
  };
  pref('intern_days', '每周可实习天数', p.intern_days_per_week?.toString());
  pref('intern_months', '可实习月数', p.intern_months?.toString());
  pref('available_from', '最早到岗时间', p.available_from, { date: true });
  pref('accept_adjustment', '是否接受调剂', p.accept_adjustment === undefined ? undefined : yes(p.accept_adjustment), { bool: true });
  pref('willing_relocate', '是否接受异地', p.willing_relocate === undefined ? undefined : yes(p.willing_relocate), { bool: true });
  pref('willing_travel', '是否接受出差', p.willing_travel === undefined ? undefined : yes(p.willing_travel), { bool: true });
  const cities = p.expected_cities.length ? p.expected_cities : (opts.cities ?? []).filter(Boolean);
  if (cities.length) {
    pref('expected_cities', '期望城市', cities.join('、'), { parts: cities.length > 1 ? [...cities] : undefined });
  }
  if (p.expected_salary_min || p.expected_salary_max) {
    const v = p.expected_salary_min && p.expected_salary_max
      ? `${p.expected_salary_min}-${p.expected_salary_max}`
      : String(p.expected_salary_min ?? p.expected_salary_max);
    pref('expected_salary', '期望月薪', v);
  }
  return out;
}

// ── 日期 ────────────────────────────────────────────────────────────────

export const DATE_FORMATS = ['ym-', 'ym.', 'ym/', 'ym年', 'ymd-', 'ymd.', 'ymd/', 'ymd年', 'y', 'm'] as const;
export type DateFmt = (typeof DATE_FORMATS)[number];

export interface YMD { y: number; m: number; d?: number }

export function parseDate(v: string): YMD | null {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(v.trim());
  if (!m) return null;
  return { y: +m[1]!, m: +m[2]!, ...(m[3] ? { d: +m[3] } : {}) };
}

/**
 * 页面要什么格式：type=month / date，或者占位提示里写着的样子（「YYYY.MM」「年/月」）。看不出来就照资料的精度写成 2024-09。
 * 资料只写到月、页面要到日的，**不编一个 1 号**
 */
export function inferDateFmt(el: { type?: string; placeholder?: string }, d: YMD): DateFmt {
  if (el.type === 'month') return 'ym-';
  if (el.type === 'date') return 'ymd-';
  const ph = el.placeholder ?? '';
  const day = /DD|日/i.test(ph);
  const sep = /YYYY\.|年\.|\d{4}\./i.test(ph) ? '.' : /YYYY\/|\d{4}\//i.test(ph) ? '/' : /年/.test(ph) && /月/.test(ph) && !/[-./]/.test(ph) ? '年' : '-';
  if (day) return `ymd${sep}` as DateFmt;
  if (/YYYY|年|月/i.test(ph)) return `ym${sep}` as DateFmt;
  return d.d ? 'ymd-' : 'ym-';
}

export function formatDate(value: string, fmt: DateFmt): { value: string } | { error: string } {
  if (value === '至今') {
    return fmt === 'y' || fmt === 'm' ? { error: '资料中为「至今」，没有年月可选' } : { value: '至今' };
  }
  const d = parseDate(value);
  if (!d) return { value };
  const mm = String(d.m).padStart(2, '0');
  if (fmt === 'y') return { value: String(d.y) };
  if (fmt === 'm') return { value: String(d.m) };
  if (fmt.startsWith('ymd')) {
    if (!d.d) return { error: '页面需要填写具体日期，资料中只写到月份' };
    const dd = String(d.d).padStart(2, '0');
    const sep = fmt.slice(3);
    return { value: sep === '年' ? `${d.y}年${mm}月${dd}日` : [d.y, mm, dd].join(sep) };
  }
  const sep = fmt.slice(2);
  return { value: sep === '年' ? `${d.y}年${mm}月` : [d.y, mm].join(sep) };
}

/** 读回来的日期是不是那一天：只比数字（2024-09、2024年9月、2024/09 都算） */
export function sameDate(shown: string, want: YMD): boolean {
  const nums = (shown.match(/\d+/g) ?? []).map(Number);
  const yi = nums.indexOf(want.y);
  if (yi < 0) return false;
  if (nums[yi + 1] !== want.m) return false;
  return want.d === undefined || nums[yi + 2] === want.d;
}

// ── 选项 ────────────────────────────────────────────────────────────────

/** 去空白、全角转半角、小写、去掉结尾的冒号和星号 */
export function norm(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, '').replace(/[*:：]+$/g, '').replace(/^[*]+/, '').toLowerCase();
}

/**
 * 说法不同、意思一样的。一组里任两个算对上。
 * 「硕士」「硕士研究生」「研究生」在一组：选项里同时有「学术硕士」「专业硕士」时两个都对上 → 算挑不出，留给你
 */
const ALIASES: string[][] = [
  ['男', '男性', 'male', 'm', '先生'],
  ['女', '女性', 'female', 'f', '女士'],
  ['中共党员', '党员', '中国共产党党员', '正式党员'],
  ['中共预备党员', '预备党员'],
  ['共青团员', '团员', '共青团'],
  ['群众', '普通群众'],
  ['汉族', '汉'],
  ['本科', '大学本科', '本科生', '学士'],
  ['硕士', '硕士研究生', '研究生', '硕士生', '学术硕士', '专业硕士', '硕士学位'],
  ['博士', '博士研究生', '博士生', '博士学位'],
  ['大专', '专科', '高职', '大学专科'],
  ['学士', '学士学位'],
  ['是', 'yes', 'y', 'true', '接受', '愿意', '服从', '可以', '能'],
  ['否', 'no', 'n', 'false', '不接受', '不愿意', '不服从', '不可以', '不能'],
  ['未婚', '单身'],
  ['已婚'],
  ['大学英语六级', 'cet6', 'cet-6', '英语六级', '六级'],
  ['大学英语四级', 'cet4', 'cet-4', '英语四级', '四级'],
  ['专业英语八级', 'tem8', 'tem-8', '专八', '英语专业八级'],
  ['专业英语四级', 'tem4', 'tem-4', '专四', '英语专业四级'],
  ['雅思', 'ielts'],
  ['托福', 'toefl'],
  ['英语', 'english', '英文'],
  ['日语', 'japanese', '日文'],
  ['全日制', '全日制统招'],
  ['至今', '在职', '至今在职', '目前在职', '仍在职'],
  ['中国', '中国大陆', '中国内地', '内地', '大陆', 'china', '中华人民共和国'],
];

/**
 * 城市在哪个省。级联的地区选择（腾讯校招的「当前所处地」：中国大陆 → 浙江省 → 杭州市）第一列是国家、第二列是省，
 * 资料里只写着「杭州」—— 不知道它在浙江，第一列就挑不出来（2026-10-05 真跑腾讯）。直辖市的「省」就是它自己。
 * 只收常见的城市；不在表里的照旧挑不出来、留给你，不猜
 */
const PROVINCE_OF: Record<string, string> = Object.fromEntries(Object.entries({
  北京: ['北京'], 上海: ['上海'], 天津: ['天津'], 重庆: ['重庆'],
  广东: ['广州', '深圳', '珠海', '佛山', '东莞', '中山', '惠州', '汕头', '江门', '湛江', '肇庆'],
  浙江: ['杭州', '宁波', '温州', '嘉兴', '湖州', '绍兴', '金华', '台州', '舟山', '衢州', '丽水'],
  江苏: ['南京', '苏州', '无锡', '常州', '南通', '扬州', '镇江', '徐州', '泰州', '盐城', '连云港', '淮安', '宿迁'],
  四川: ['成都', '绵阳', '德阳', '宜宾', '南充'], 湖北: ['武汉', '宜昌', '襄阳'], 湖南: ['长沙', '株洲', '湘潭', '岳阳', '衡阳'],
  陕西: ['西安', '咸阳', '宝鸡'], 山东: ['济南', '青岛', '烟台', '潍坊', '临沂', '淄博', '威海'],
  福建: ['福州', '厦门', '泉州', '漳州'], 安徽: ['合肥', '芜湖', '蚌埠'], 河南: ['郑州', '洛阳', '开封'], 河北: ['石家庄', '保定', '唐山', '廊坊'],
  辽宁: ['沈阳', '大连'], 吉林: ['长春', '吉林'], 黑龙江: ['哈尔滨', '大庆'], 江西: ['南昌', '赣州', '九江'], 山西: ['太原', '大同'],
  云南: ['昆明', '大理'], 贵州: ['贵阳', '遵义'], 广西: ['南宁', '桂林', '柳州'], 海南: ['海口', '三亚'],
  甘肃: ['兰州'], 青海: ['西宁'], 宁夏: ['银川'], 新疆: ['乌鲁木齐'], 西藏: ['拉萨'], 内蒙古: ['呼和浩特', '包头'],
  香港: ['香港'], 澳门: ['澳门'], 台湾: ['台北', '新北', '台中', '高雄'],
}).flatMap(([prov, cities]) => cities.map((c) => [c, prov])));

/** 「杭州」「杭州市」→ ['中国', '浙江', '杭州']；不认得的城市返回 null */
export function regionPath(city: string): string[] | null {
  const core = placeCore(city);
  const prov = PROVINCE_OF[core];
  return prov ? ['中国', prov, core] : null;
}

const OUTSIDE_MAINLAND = new Set(['香港', '澳门', '台湾']);

/**
 * 英文表的地点：Greenhouse、Lever 的地点框打「上海」什么都搜不出，打「Shanghai」才出「Shanghai, China」（2026-10-05 真跑）。
 * 只收上面那张表里的城市和省；拼写照各家地图服务的写法（Xi'an、Inner Mongolia）
 */
const CITY_EN: Record<string, string> = {
  北京: 'Beijing', 上海: 'Shanghai', 天津: 'Tianjin', 重庆: 'Chongqing',
  广州: 'Guangzhou', 深圳: 'Shenzhen', 珠海: 'Zhuhai', 佛山: 'Foshan', 东莞: 'Dongguan', 中山: 'Zhongshan', 惠州: 'Huizhou', 汕头: 'Shantou', 江门: 'Jiangmen', 湛江: 'Zhanjiang', 肇庆: 'Zhaoqing',
  杭州: 'Hangzhou', 宁波: 'Ningbo', 温州: 'Wenzhou', 嘉兴: 'Jiaxing', 湖州: 'Huzhou', 绍兴: 'Shaoxing', 金华: 'Jinhua', 台州: 'Taizhou', 舟山: 'Zhoushan', 衢州: 'Quzhou', 丽水: 'Lishui',
  南京: 'Nanjing', 苏州: 'Suzhou', 无锡: 'Wuxi', 常州: 'Changzhou', 南通: 'Nantong', 扬州: 'Yangzhou', 镇江: 'Zhenjiang', 徐州: 'Xuzhou', 泰州: 'Taizhou', 盐城: 'Yancheng', 连云港: 'Lianyungang', 淮安: "Huai'an", 宿迁: 'Suqian',
  成都: 'Chengdu', 绵阳: 'Mianyang', 德阳: 'Deyang', 宜宾: 'Yibin', 南充: 'Nanchong', 武汉: 'Wuhan', 宜昌: 'Yichang', 襄阳: 'Xiangyang',
  长沙: 'Changsha', 株洲: 'Zhuzhou', 湘潭: 'Xiangtan', 岳阳: 'Yueyang', 衡阳: 'Hengyang', 西安: "Xi'an", 咸阳: 'Xianyang', 宝鸡: 'Baoji',
  济南: 'Jinan', 青岛: 'Qingdao', 烟台: 'Yantai', 潍坊: 'Weifang', 临沂: 'Linyi', 淄博: 'Zibo', 威海: 'Weihai',
  福州: 'Fuzhou', 厦门: 'Xiamen', 泉州: 'Quanzhou', 漳州: 'Zhangzhou', 合肥: 'Hefei', 芜湖: 'Wuhu', 蚌埠: 'Bengbu', 郑州: 'Zhengzhou', 洛阳: 'Luoyang', 开封: 'Kaifeng',
  石家庄: 'Shijiazhuang', 保定: 'Baoding', 唐山: 'Tangshan', 廊坊: 'Langfang', 沈阳: 'Shenyang', 大连: 'Dalian', 长春: 'Changchun', 吉林: 'Jilin', 哈尔滨: 'Harbin', 大庆: 'Daqing',
  南昌: 'Nanchang', 赣州: 'Ganzhou', 九江: 'Jiujiang', 太原: 'Taiyuan', 大同: 'Datong', 昆明: 'Kunming', 大理: 'Dali', 贵阳: 'Guiyang', 遵义: 'Zunyi',
  南宁: 'Nanning', 桂林: 'Guilin', 柳州: 'Liuzhou', 海口: 'Haikou', 三亚: 'Sanya', 兰州: 'Lanzhou', 西宁: 'Xining', 银川: 'Yinchuan', 乌鲁木齐: 'Urumqi', 拉萨: 'Lhasa',
  呼和浩特: 'Hohhot', 包头: 'Baotou', 香港: 'Hong Kong', 澳门: 'Macau', 台北: 'Taipei', 新北: 'New Taipei', 台中: 'Taichung', 高雄: 'Kaohsiung',
};
const PROV_EN: Record<string, string> = {
  北京: 'Beijing', 上海: 'Shanghai', 天津: 'Tianjin', 重庆: 'Chongqing', 广东: 'Guangdong', 浙江: 'Zhejiang', 江苏: 'Jiangsu', 四川: 'Sichuan', 湖北: 'Hubei',
  湖南: 'Hunan', 陕西: 'Shaanxi', 山东: 'Shandong', 福建: 'Fujian', 安徽: 'Anhui', 河南: 'Henan', 河北: 'Hebei', 辽宁: 'Liaoning', 吉林: 'Jilin', 黑龙江: 'Heilongjiang',
  江西: 'Jiangxi', 山西: 'Shanxi', 云南: 'Yunnan', 贵州: 'Guizhou', 广西: 'Guangxi', 海南: 'Hainan', 甘肃: 'Gansu', 青海: 'Qinghai', 宁夏: 'Ningxia', 新疆: 'Xinjiang',
  西藏: 'Tibet', 内蒙古: 'Inner Mongolia', 香港: 'Hong Kong', 澳门: 'Macau', 台湾: 'Taiwan',
};
const enKey = (s: string): string =>
  norm(s).replace(/['’`]/g, '').replace(/(municipality|province|autonomousregion|specialadministrativeregion|sar|sheng|shi|city|prefecture)$/, '');
// 英文同名的两座城市（台州 / 泰州都是 Taizhou）不反查：拿英文名认不出是哪一座
const CORE_OF_EN = new Map<string, string>();
for (const [zh, e] of Object.entries(CITY_EN)) CORE_OF_EN.set(enKey(e), CORE_OF_EN.has(enKey(e)) ? '' : zh);
const CHINA = new Set(['china', 'chn', 'cn', 'prc', 'mainlandchina', 'chinamainland', 'peoplesrepublicofchina', '中国', '中国大陆', '中国内地']);

/** 资料里的城市在英文表上搜什么：「上海」→ Shanghai；不认得的不猜 */
export function placeEnglish(value: string): string | null {
  return CITY_EN[placeCore(value)] ?? null;
}

/**
 * 「上海」和英文表的地点选项是不是同一个地方：「Shanghai, China」「Shanghai, Shanghai Municipality, Shanghai, CHN」「Hangzhou, Zhejiang, China」是；
 * 「Shanghai, North Carolina, United States」「Shanghai, AL, USA」不是（同名的美国小镇），「Taizhou, Jiangsu, China」对台州也不是（那是泰州）。
 * 第一段要是这座城市，后面每一段只能是它自己、它的省、或者中国
 */
function samePlaceEn(value: string, option: string): boolean {
  if (!/[a-z]/i.test(option)) return false;
  const core = PROVINCE_OF[placeCore(value)] ? placeCore(value) : CORE_OF_EN.get(enKey(value)) || undefined;
  if (!core) return false;
  const city = enKey(CITY_EN[core] ?? '');
  const prov = enKey(PROV_EN[PROVINCE_OF[core]!] ?? '');
  const parts = option.split(/[,，]/).map((x) => enKey(x)).filter(Boolean);
  if (!parts.length || parts[0] !== city) return false;
  return parts.slice(1).every((x) => x === city || x === prov || CHINA.has(x));
}

/** 复姓。不在表里的按第一个字是姓 */
const COMPOUND_SURNAMES = ['欧阳', '司马', '上官', '诸葛', '东方', '皇甫', '尉迟', '公孙', '慕容', '长孙', '宇文', '司徒', '令狐', '夏侯', '轩辕', '端木', '西门', '南宫', '独孤', '呼延', '闻人', '赫连', '澹台', '公羊', '万俟', '申屠', '钟离', '太史', '濮阳', '淳于', '单于', '百里', '东郭', '司空'];

/** 「林知远」→ 林 / 知远；带「·」的（少数民族、外文译名）和长度不像的不拆 */
export function splitZhName(name: string): { family: string; given: string } | null {
  const n = name.replace(/\s+/g, '');
  if (!/^[\u4e00-\u9fff]{2,4}$/.test(n)) return null;
  const family = COMPOUND_SURNAMES.find((x) => n.startsWith(x) && n.length > x.length) ?? n[0]!;
  return { family, given: n.slice(family.length) };
}

/** 常见姓的拼音：用来认英文名里哪一段是姓。多音的都写上（曾 zeng、单 shan）*/
const SURNAME_PINYIN: Record<string, string[]> = {
  王: ['wang'], 李: ['li', 'lee'], 张: ['zhang', 'chang'], 刘: ['liu', 'lau'], 陈: ['chen', 'chan'], 杨: ['yang'], 黄: ['huang', 'wong'], 赵: ['zhao'], 吴: ['wu', 'ng'], 周: ['zhou', 'chow'],
  徐: ['xu'], 孙: ['sun'], 马: ['ma'], 朱: ['zhu'], 胡: ['hu'], 郭: ['guo'], 何: ['he', 'ho'], 高: ['gao'], 林: ['lin', 'lam'], 罗: ['luo', 'law'],
  郑: ['zheng', 'cheng'], 梁: ['liang'], 谢: ['xie'], 宋: ['song'], 唐: ['tang'], 许: ['xu'], 韩: ['han'], 冯: ['feng'], 邓: ['deng'], 曹: ['cao'],
  彭: ['peng'], 曾: ['zeng'], 肖: ['xiao'], 萧: ['xiao'], 田: ['tian'], 董: ['dong'], 袁: ['yuan'], 潘: ['pan'], 于: ['yu'], 蒋: ['jiang'], 蔡: ['cai'],
  余: ['yu'], 杜: ['du'], 叶: ['ye'], 程: ['cheng'], 苏: ['su'], 魏: ['wei'], 吕: ['lv', 'lu', 'lyu'], 丁: ['ding'], 任: ['ren'], 沈: ['shen'],
  姚: ['yao'], 卢: ['lu'], 姜: ['jiang'], 崔: ['cui'], 钟: ['zhong'], 谭: ['tan'], 陆: ['lu'], 汪: ['wang'], 范: ['fan'], 金: ['jin'], 石: ['shi'],
  廖: ['liao'], 贾: ['jia'], 夏: ['xia'], 韦: ['wei'], 付: ['fu'], 傅: ['fu'], 方: ['fang'], 白: ['bai'], 邹: ['zou'], 孟: ['meng'], 熊: ['xiong'],
  秦: ['qin'], 邱: ['qiu'], 江: ['jiang'], 尹: ['yin'], 薛: ['xue'], 闫: ['yan'], 阎: ['yan'], 段: ['duan'], 雷: ['lei'], 侯: ['hou'], 龙: ['long'],
  史: ['shi'], 陶: ['tao'], 黎: ['li'], 贺: ['he'], 顾: ['gu'], 毛: ['mao'], 郝: ['hao'], 龚: ['gong'], 邵: ['shao'], 万: ['wan'], 钱: ['qian'],
  严: ['yan'], 覃: ['qin'], 武: ['wu'], 戴: ['dai'], 莫: ['mo'], 孔: ['kong'], 向: ['xiang'], 汤: ['tang'], 常: ['chang'], 温: ['wen'], 康: ['kang'],
  施: ['shi'], 文: ['wen'], 牛: ['niu'], 樊: ['fan'], 葛: ['ge'], 邢: ['xing'], 安: ['an'], 齐: ['qi'], 易: ['yi'], 乔: ['qiao'], 伍: ['wu'],
  庞: ['pang'], 颜: ['yan'], 倪: ['ni'], 庄: ['zhuang'], 聂: ['nie'], 章: ['zhang'], 鲁: ['lu'], 岳: ['yue'], 翟: ['zhai'], 殷: ['yin'], 詹: ['zhan'],
  申: ['shen'], 欧: ['ou'], 耿: ['geng'], 关: ['guan'], 兰: ['lan'], 焦: ['jiao'], 俞: ['yu'], 左: ['zuo'], 柳: ['liu'], 甘: ['gan'], 祝: ['zhu'],
  包: ['bao'], 宁: ['ning'], 尚: ['shang'], 符: ['fu'], 舒: ['shu'], 阮: ['ruan'], 柯: ['ke'], 纪: ['ji'], 梅: ['mei'], 童: ['tong'], 凌: ['ling'],
  毕: ['bi'], 单: ['shan'], 季: ['ji'], 裴: ['pei'], 霍: ['huo'], 涂: ['tu'], 成: ['cheng'], 苗: ['miao'], 谷: ['gu'], 盛: ['sheng'], 曲: ['qu'],
  翁: ['weng'], 冉: ['ran'], 骆: ['luo'], 蓝: ['lan'], 路: ['lu'], 游: ['you'], 辛: ['xin'], 靳: ['jin'], 管: ['guan'], 柴: ['chai'], 蒙: ['meng'],
  鲍: ['bao'], 华: ['hua'], 喻: ['yu'], 祁: ['qi'], 蒲: ['pu'], 房: ['fang'], 滕: ['teng'], 屈: ['qu'], 饶: ['rao'], 解: ['xie'], 牟: ['mou'],
  艾: ['ai'], 尤: ['you'], 阳: ['yang'], 时: ['shi'], 穆: ['mu'], 农: ['nong'], 司: ['si'], 卓: ['zhuo'], 古: ['gu'], 吉: ['ji'], 缪: ['miao'],
  简: ['jian'], 车: ['che'], 项: ['xiang'], 连: ['lian'], 芦: ['lu'], 麦: ['mai'], 褚: ['chu'], 娄: ['lou'], 窦: ['dou'], 戚: ['qi'], 岑: ['cen'],
  景: ['jing'], 党: ['dang'], 宫: ['gong'], 费: ['fei'], 卜: ['bu'], 冷: ['leng'], 晏: ['yan'], 席: ['xi'], 卫: ['wei'], 米: ['mi'], 柏: ['bai'],
  宗: ['zong'], 瞿: ['qu'], 桂: ['gui'], 全: ['quan'], 佟: ['tong'], 应: ['ying'], 臧: ['zang'], 闵: ['min'], 苟: ['gou'], 邬: ['wu'], 边: ['bian'],
  卞: ['bian'], 姬: ['ji'], 师: ['shi'], 和: ['he'], 仇: ['qiu'], 栾: ['luan'], 隋: ['sui'], 商: ['shang'], 刁: ['diao'], 沙: ['sha'], 荣: ['rong'],
  巫: ['wu'], 寇: ['kou'], 桑: ['sang'], 郎: ['lang'], 甄: ['zhen'], 丛: ['cong'], 仲: ['zhong'], 虞: ['yu'], 敖: ['ao'], 巩: ['gong'], 明: ['ming'],
  佘: ['she'], 池: ['chi'], 查: ['zha'], 麻: ['ma'], 苑: ['yuan'], 迟: ['chi'], 邝: ['kuang'], 封: ['feng'], 欧阳: ['ouyang'], 司马: ['sima'],
  上官: ['shangguan'], 诸葛: ['zhuge'], 东方: ['dongfang'], 皇甫: ['huangfu'], 慕容: ['murong'], 司徒: ['situ'], 令狐: ['linghu'], 夏侯: ['xiahou'],
};

/**
 * 英文名哪段是姓、哪段是名。「Zhiyuan Lin」配中文姓「林」→ First Zhiyuan / Last Lin；「LIN Zhiyuan」全大写那段是姓。
 * 认不出来（中文姓不在表里、也没有全大写）返回 null，不按「西式顺序」猜
 */
export function splitEnName(name: string, familyZh?: string): { first: string; last: string } | null {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const key = (s: string): string => s.toLowerCase().replace(/[^a-zü]/g, '').replace(/ü/g, 'v');
  const pinyin = familyZh ? SURNAME_PINYIN[familyZh] : undefined;
  let at = -1;
  if (pinyin) {
    const hits = [0, parts.length - 1].filter((i) => pinyin.includes(key(parts[i]!)));
    if (hits.length === 1) at = hits[0]!;
    // 名字和姓是同一个拼音（杨洋 Yang Yang）：哪边都一样，按西式顺序
    else if (hits.length === 2 && key(parts[0]!) === key(parts[parts.length - 1]!)) at = parts.length - 1;
  }
  if (at < 0) {
    const caps = [0, parts.length - 1].filter((i) => parts[i]!.length >= 2 && parts[i] === parts[i]!.toUpperCase() && /[A-Z]/.test(parts[i]!));
    if (caps.length === 1) at = caps[0]!;
  }
  if (at < 0) return null;
  const rest = parts.filter((_, i) => i !== at).join(' ');
  return { first: rest, last: parts[at]! };
}
const ALIAS_OF = new Map<string, Set<string>>();
for (const g of ALIASES) {
  const set = new Set(g.map(norm));
  for (const w of set) {
    const prev = ALIAS_OF.get(w);
    ALIAS_OF.set(w, prev ? new Set([...prev, ...set]) : set);
  }
}

/**
 * 同一组里别的说法，给下拉框打字搜用：证书框里搜「CET6」什么都不出、搜「大学英语六级」才有（2026-10-05 字节）。
 * 是 / 否、性别这种一个字母的不给 —— 没有人在搜索框里搜它们
 */
export function aliasesOf(value: string): string[] {
  const g = ALIASES.find((x) => x.some((w) => norm(w) === norm(value)));
  if (!g || g.includes('yes') || g.includes('male') || g.includes('female')) return [];
  return g.filter((w) => norm(w) !== norm(value) && [...w].length >= 2);
}

/** 地名去掉行政区划的尾巴：浙江省 → 浙江、杭州市 → 杭州 */
const placeCore = (s: string): string =>
  norm(s).replace(/(特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|自治州|地区|省|市|盟|县|区)$/, '');

/** 「5」「5天」「5 个月」→ 5；带「以上」「以下」「-」的不算单个数 */
const numberOf = (s: string): number | null => {
  const m = /^(\d+(?:\.\d+)?)(天|日|个月|月|周|年|次|人|days?|months?|years?)?$/.exec(norm(s));
  return m ? Number(m[1]) : null;
};

/** 括号里的补充说明不算：「浙江大学(985)」和「浙江大学」是同一所 */
const bare = (s: string): string => s.replace(/[(（][^)）]*[)）]/g, '');
/** 选项头上或尾巴上的国家区号：「中国+86」「China (+86)」「+86 中国」→ +86 */
const dialOf = (s: string): string | null => {
  const m = /^\(?(\+\d{1,4})\)?|\(?(\+\d{1,4})\)?$/.exec(bare(s)) ?? /\((\+\d{1,4})\)$/.exec(s);
  return m ? (m[1] ?? m[2] ?? null) : null;
};
/** 再去掉国家区号（「China +86」）。只给别名和模型点名用 —— 「English (ENG)」「China +86」 */
const noted = (s: string): string => bare(s).replace(/^\(?\+\d{1,4}\)?|\(?\+\d{1,4}\)?$/g, '');

/**
 * 两个说法是不是一回事（不含范围）：一样、同组别名、同一个地名、同一个数。
 *
 * **不认「一个包着另一个」。** 「浙江大学」包在「浙江大学城市学院」里，「接受」包在「不接受」里 ——
 * 包含关系认出来的多半是另一所学校、相反的回答
 */
export function sameAnswer(value: string, option: string, opts: { bool?: boolean } = {}): boolean {
  const a = norm(value);
  const b = norm(option);
  if (!a || !b) return false;
  if (a === b || (bare(a) && bare(a) === bare(b))) return true;
  // 选项带着补充说明也认别名：「English (ENG)」是英语（Lever），「China +86」是中国（手机号的国家区号）
  const b2 = noted(b);
  if (ALIAS_OF.get(a)?.has(b) || (b2 && ALIAS_OF.get(a)?.has(b2))) return true;
  // 资料是区号「+86」、选项把国家写在前面「中国+86」（2026-10-14 腾讯校招）：区号一字不差才算，+86 不是 +886
  if (/^\+\d{1,4}$/.test(a) && dialOf(b) === a) return true;
  if (opts.bool) return false;
  if (placeCore(a) && placeCore(a) === placeCore(b) && placeCore(a).length >= 2) return true;
  if (samePlaceEn(value, option)) return true;
  const na = numberOf(a);
  return na !== null && na === numberOf(b);
}

/** 模型点名一个选项时多认一种：范围。「3-6个月」包得住 6，「5天以上」包得住 5、6，「3天以下」包得住 3 */
function inRange(value: string, option: string): boolean {
  const n = numberOf(value);
  if (n === null) return false;
  const o = norm(option);
  const r = /^(\d+(?:\.\d+)?)[-–~至到](\d+(?:\.\d+)?)/.exec(o);
  if (r) return n >= Number(r[1]) && n <= Number(r[2]);
  const up = /^(\d+(?:\.\d+)?)\D{0,3}(以上|及以上|或以上|\+)/.exec(o);
  if (up) return n >= Number(up[1]);
  const down = /^(\d+(?:\.\d+)?)\D{0,3}(以下|及以下|以内)/.exec(o);
  if (down) return n <= Number(down[1]);
  return false;
}

const PLACEHOLDER = /^(请选择|请输入|--|—|select|choose|please)/i;

export type OptionMatch = { index: number } | { error: string };

/**
 * 在选项里找和资料对上的那一项。只认唯一的一项：对上两项（「学术硕士」「专业硕士」）就是挑不出来，
 * 不替人挑。`hint` 是模型点名的选项：它必须在选项里，并且和资料是一回事（含范围）—— 模型只能帮着在几个
 * 说法里认，不能拿一个对不上的选项顶上
 */
export function matchOption(value: string, options: string[], opts: { bool?: boolean; hint?: string } = {}): OptionMatch {
  const live = options.map((o, i) => ({ o, i })).filter((x) => x.o.trim() && !PLACEHOLDER.test(x.o.trim()));
  if (opts.hint) {
    const h = norm(opts.hint);
    // 模型点名「China」、选项写的是「China +86」：去掉补充说明之后一样也算点的是它
    const hit = live.find((x) => norm(x.o) === h) ?? live.find((x) => noted(norm(x.o)) === h);
    if (!hit) return { error: `选项中没有「${opts.hint}」` };
    if (!sameAnswer(value, hit.o, opts) && !(!opts.bool && inRange(value, hit.o))) {
      return { error: `「${hit.o}」与资料中的「${value}」不一致` };
    }
    return { index: hit.i };
  }
  const exact = live.filter((x) => norm(x.o) === norm(value));
  if (exact.length >= 1) return { index: exact[0]!.i };
  const same = live.filter((x) => sameAnswer(value, x.o, opts));
  if (same.length === 1) return { index: same[0]!.i };
  if (same.length > 1) return { error: `多个选项都可能是「${value}」：${same.slice(0, 4).map((x) => `「${x.o}」`).join('')}` };
  return { error: `选项中没有与「${value}」对应的项` };
}

// ── 填给别人的格子 ──────────────────────────────────────────────────────

/** 问的是别人的那几类：你的姓名、手机填进去，是一份写着错误联系人的申请 */
const OTHERS = /紧急联系人|紧急联络|联系人|家庭成员|家属|父亲|母亲|父母|配偶|亲属|推荐人|内推人|证明人|介绍人|担保人|监护人|referee|reference|emergency|guardian|recommender/i;

/** 这一格（字段名 + 所在那一段的抬头）问的是不是别人 */
export function asksAboutOthers(context: string): string | null {
  const m = OTHERS.exec(context);
  return m ? m[0] : null;
}

/** 紧急联系人的资料能填进哪几种格子。推荐人、内推人、证明人也是「别人」，可不是你的紧急联系人 */
const EMERGENCY = /紧急联系人|紧急联络|家属|家庭成员|亲属|父亲|母亲|父母|配偶|监护人|emergency|guardian|(^|[^推荐证明介绍担保内])联系人/i;

export function asksForEmergencyContact(context: string): boolean {
  return EMERGENCY.test(context);
}
