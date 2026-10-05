import { z } from 'zod';
import { IsoDate } from './common.js';

/**
 * 结构化档案 = 登记性事实（DESIGN §5.1 / §5.2）。
 *
 * 这里的任何值永不经过改写模型。自动填表照抄它，AI 改写只动 claims。
 * 这条边界在类型层就分开，不靠提示词约束。
 */

export const EducationRecord = z.object({
  school: z.string().min(1),
  degree: z.enum(['大专', '本科', '硕士', '博士', '其他']),
  major: z.string().min(1),
  start_at: IsoDate,
  end_at: IsoDate.nullable().default(null),
  /** 统招与否在国内表单里是独立字段，必须如实填 */
  is_statutory: z.boolean().optional(),
  /** 学习形式。和统招是两回事：非全日制研究生也是统招 */
  study_mode: z.enum(['全日制', '非全日制']).optional(),
  gpa: z.string().optional(),
  /**
   * 以下几项只给网申用，原样照抄：学院 / 院系、专业排名（「前 10%」「5/120」）、主修课程、研究方向（字节叫「领域方向」）、
   * 实验室、导师、论文。2026-10-05 真跑腾讯校招、字节校招：研究生那一段这几格分开问，都是必答或常答
   */
  college: z.string().optional(),
  rank: z.string().optional(),
  courses: z.string().optional(),
  research: z.string().optional(),
  lab: z.string().optional(),
  advisor: z.string().optional(),
  /** 论文：题目、期刊或会议、第几作者，写成一段 */
  papers: z.string().optional(),
});

export const EmploymentRecord = z.object({
  /** 公司全称，不是简称 —— 表单和背调用的是全称 */
  company: z.string().min(1),
  department: z.string().optional(),
  title: z.string().min(1),
  city: z.string().optional(),
  /**
   * 实习还是正式工作。
   *
   * 网申表单几乎都把这两栏分开问（「工作经历」和「实习经历」是两张表），
   * 混成一栏的后果很实际：一段三个月的实习被当成正式履历填进去，
   * 是背调会查出来的事。默认「工作」——存量数据没有这个字段，
   * 而存量里绝大多数是正式工作。
   */
  kind: z.enum(['工作', '实习']).default('工作'),
  start_at: IsoDate,
  end_at: IsoDate.nullable().default(null),
  is_current: z.boolean().default(false),
  leaving_reason: z.string().optional(),
  /**
   * 工作内容：你自己写的一段，网申表单「工作内容 / 工作描述」那一格原样填。
   * 简历里的经历要点不从这里来 —— 那些走经历要点和它们的证据
   */
  description: z.string().optional(),
});

/**
 * 项目经历（网申用）。表单几乎都单独问一栏，名称、角色、时间、描述 —— 描述是你自己写的，原样填。
 * 简历上的项目表述仍然出自经历要点，这里不参与简历生成
 */
export const ProjectRecord = z.object({
  name: z.string().min(1),
  role: z.string().optional(),
  start_at: IsoDate.optional(),
  end_at: IsoDate.nullable().default(null),
  description: z.string().optional(),
  link: z.string().optional(),
});

export const CertificateRecord = z.object({
  name: z.string().min(1),
  issuer: z.string().optional(),
  credential_id: z.string().optional(),
  issued_at: IsoDate,
  /** 有效期。过期证书禁止进入简历与表单（DESIGN §13.7） */
  expires_at: IsoDate.nullable().default(null),
});

export const LanguageRecord = z.object({
  language: z.string().min(1),
  /** 掌握程度：母语 / 精通 / 熟练 / 良好 / 一般。网申的「语言能力」常常只问这一格，不问考试 */
  level: z.string().optional(),
  exam: z.string().optional(),
  score: z.string().optional(),
  issued_at: IsoDate.optional(),
  expires_at: IsoDate.nullable().default(null),
});

export const AwardRecord = z.object({
  name: z.string().min(1),
  level: z.string().optional(),
  issuer: z.string().optional(),
  issued_at: IsoDate,
  /** 竞赛、奖项的描述：网申「竞赛」一栏的描述格原样填 */
  description: z.string().optional(),
});

export const ProfileRecords = z
  .object({
    education: z.array(EducationRecord).default([]),
    employment: z.array(EmploymentRecord).default([]),
    certificate: z.array(CertificateRecord).default([]),
    language: z.array(LanguageRecord).default([]),
    award: z.array(AwardRecord).default([]),
    project: z.array(ProjectRecord).default([]),
  })
  .default({});

/**
 * 网申常答：你写好的回答（「自我评价」「职业规划」「期望薪资：面议」……）。
 *
 * 助手填表时按问题对上表单里的那一格、把回答**原样**填进去 —— 一个字都不改。
 * 决策类的问题（期望薪资、到岗时间）也可以写在这里：写下来就是你预先做好的决定，助手照填，
 * 填完在结果里单独列出来让你核对。没写的决策项照旧留给你
 */
export const ProfileAnswer = z.object({
  q: z.string().min(1),
  a: z.string().min(1),
});

/**
 * 期望字段不属于档案 —— 它随岗位而变。
 * 这里只是默认值，每次投递可覆盖（applications.prefs_override）。
 */
export const PreferenceDefaults = z
  .object({
    expected_salary_min: z.number().int().positive().optional(),
    expected_salary_max: z.number().int().positive().optional(),
    expected_cities: z.array(z.string()).default([]),
    available_from: IsoDate.optional(),
    willing_relocate: z.boolean().optional(),
    willing_travel: z.boolean().optional(),
    /**
     * 实习意向。三项都是决策字段：「每周来几天」「接不接受调剂」对每一家的答案都可能不一样。
     * 读表逐项勾的那条路只把它们当提示；网申助手按它们填（2026-10-05 用户要求「根据预设的信息完成填写」），
     * 填完在结果里单独列出来让你核对。
     */
    intern_days_per_week: z.number().int().min(1).max(7).optional(),
    intern_months: z.number().positive().optional(),
    /** 接受岗位 / 城市调剂 */
    accept_adjustment: z.boolean().optional(),
  })
  .default({});

export const Profile = z
  .object({
    /** 标量登记字段：name.zh / phone / email / city / github … */
    fields: z.record(z.string(), z.string()).default({}),
    records: ProfileRecords,
    preferences: PreferenceDefaults,
    answers: z.array(ProfileAnswer).default([]),
  })
  .strict();
export type Profile = z.infer<typeof Profile>;

export const REQUIRED_PROFILE_FIELDS = ['name.zh', 'phone', 'email'] as const;

/**
 * 网申表单几乎都必填、简历用不着的几项（2026-10-05 对着腾讯、字节、小鹏、携程的申请表数出来的）。
 *
 * 和上面那组分开：那组空着就不能生成简历（error），这组空着只提醒（warn）—— 没填证件号码的人
 * 照样该能先出一份简历。外壳的个人资料面板照这两张表标「网申必填」，改这里要一起改
 */
export const APPLY_PROFILE_FIELDS = ['id.type', 'id.number'] as const;
export const APPLY_EDUCATION_FIELDS = ['school', 'degree', 'major', 'college', 'start_at', 'end_at', 'study_mode'] as const;

/**
 * 你在找哪一类机会。
 *
 * 这一栏会改变打分口径，不只是个标签：
 *   - 实习 / 校招：工作年限那一维不适用（应届生没有年限，拿它比只会全员扣分）
 *   - 社招：JD 里写「限应届」的岗位对你没有意义
 * 所以它必须显式选，不能从别的字段猜。
 */
export const SeekingKind = z.enum(['实习', '校招', '社招']);
export type SeekingKind = z.infer<typeof SeekingKind>;

/** 自动填表的字段三分类（DESIGN §7.2）。M2 用，M0 先把类型定死。 */
export const FieldClass = z.enum(['registry', 'narrative', 'decision']);
export type FieldClass = z.infer<typeof FieldClass>;

export const RepoEntry = z.object({
  full_name: z.string().min(1),
  local_path: z.string().min(1),
  /** 决定这个仓库的代码能不能发给云端模型。路由层按它强制拦截，不是标签。 */
  visibility: z.enum(['public', 'private', 'nda']),
  /**
   * 你在这个仓库里用过的 author 身份（邮箱或姓名）。
   * 人在不同公司、不同时期用不同的 git 邮箱是常态，只填一个会让归因少算一半。
   * 留空则回退到 profile.fields.email + git config user.email。
   */
  authors: z.array(z.string()).default([]),
  /**
   * 这份代码是怎么来的。
   *
   * `archive`（上传的压缩包）没有提交历史，做不了归因 ——
   * 「哪些代码是你写的」它回答不了，只能出结构和解读。
   * 界面据此说明白，而不是让人对着一个永远是 0 的归因数字纳闷。
   */
  source: z.enum(['git', 'archive']).default('git'),
  /** 只看这个日期之后的提交。老仓库全量扫既慢又会把早年的练手代码算进来。 */
  since: z.string().optional(),
  /** 额外排除的目录（除内置的 node_modules / vendor / dist 等之外） */
  exclude: z.array(z.string()).default([]),
  /**
   * 代码地图这一层的敏感级，单独一栏。
   *
   * 地图的载荷和解读的载荷不是一回事：解读要发脱敏源码，地图只发
   * 路径、模块名、import 边，一行文件内容都不含。把一个 private 仓库的
   * 结构摘要交给云端模型，和把它的源码交出去，是两个量级的决定。
   *
   * 但路径本身也会泄密 —— `internal/wanxiang-settlement` 这种目录名，
   * 泄露的是客户和业务线。所以：
   *
   *   - 不填就跟随 `visibility`，永远不会比它更宽
   *   - 想放宽必须逐个仓库明确写，而且界面会把要发出去的整段内容摆给你看
   *
   * 换句话说，这一栏只能把地图这一层单独放宽，动不了 `code_analysis`。
   */
  map_visibility: z.enum(['public', 'private', 'nda']).optional(),
});
export type RepoEntry = z.infer<typeof RepoEntry>;

export const ReposFile = z.object({ repos: z.array(RepoEntry).default([]) }).strict();
export type ReposFile = z.infer<typeof ReposFile>;

/** 兼容旧名 */
export const REPOS_ENTRY = RepoEntry;
