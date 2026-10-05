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
}

/** 档案里认得的标量字段：给模型看的名字、是不是不显示值、是不是地名（级联按段选） */
const BASIC: Record<string, { label: string; secret?: boolean; place?: boolean; date?: boolean }> = {
  'name.zh': { label: '姓名' },
  'name.en': { label: '英文名 / 拼音' },
  gender: { label: '性别' },
  birth: { label: '出生年月', date: true },
  phone: { label: '手机', secret: true },
  email: { label: '邮箱', secret: true },
  wechat: { label: '微信号', secret: true },
  political: { label: '政治面貌' },
  ethnicity: { label: '民族' },
  marital: { label: '婚姻状况' },
  city: { label: '现居城市', place: true },
  hometown: { label: '籍贯', place: true },
  hukou: { label: '户口所在地', place: true },
  github: { label: 'GitHub' },
  website: { label: '个人主页' },
};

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
      key: k, group: '基本信息', label: meta?.label ?? k, value: String(v), kind: 'basic', personal: true,
      secret: meta?.secret ?? SECRET_KEY.test(k),
      date: meta?.date,
      parts: meta?.place ? splitPlace(String(v)) : undefined,
    });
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
    if (e.gpa) add({ key: k('gpa'), group, label: 'GPA', value: e.gpa, kind: 'edu' });
    if (e.rank) add({ key: k('rank'), group, label: '专业排名', value: e.rank, kind: 'edu' });
    if (e.courses) add({ key: k('courses'), group, label: '主修课程', value: e.courses, kind: 'edu', long: e.courses.length > LONG });
    if (e.research) add({ key: k('research'), group, label: '研究方向', value: e.research, kind: 'edu', long: e.research.length > LONG });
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
const ALIAS_OF = new Map<string, Set<string>>();
for (const g of ALIASES) {
  const set = new Set(g.map(norm));
  for (const w of set) {
    const prev = ALIAS_OF.get(w);
    ALIAS_OF.set(w, prev ? new Set([...prev, ...set]) : set);
  }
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
  if (ALIAS_OF.get(a)?.has(b)) return true;
  if (opts.bool) return false;
  if (placeCore(a) && placeCore(a) === placeCore(b) && placeCore(a).length >= 2) return true;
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
    const hit = live.find((x) => norm(x.o) === h);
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
