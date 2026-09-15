import { z } from 'zod';

/**
 * 打分规则。它是 data/facts/rubric/*.yaml 里的一个文件，
 * `rubric_version` 由文件内容的 hash 派生 —— 不手写版本号，
 * 手写的一定会忘记改，然后你有两套规则产出的分数共用一个标签，永远对不上账。
 *
 * 条件是封闭枚举，不是可写表达式。写成表达式就要配一个求值器，
 * 那既是过度设计，也是一个把「配置文件」变成「可执行代码」的安全气味。
 */

export const CapCondition = z.enum([
  'core_stack_below_half', // 核心技术栈命中不足一半
  'core_stack_zero', // 一个都没命中
  'hard_gate_failed', // 有硬门槛未过
  'outsourcing_likely', // 外包概率超过阈值
  'schedule_bad', // 大小周 / 996
  'salary_below_floor', // 薪资低于你的下限
  'coverage_low', // 披露维度太少
  'role_mismatch', // 职能族不在你的目标里
  'core_stack_unknown', // JD 里一个技术词都没有 —— 评不了，不是「都满足」
  'hire_type_mismatch', // 招聘类型对不上：你要实习，它是社招岗
]);
export type CapCondition = z.infer<typeof CapCondition>;

export const ScoreDimension = z.enum([
  'core_stack',
  'experience',
  'salary',
  'location',
  'schedule',
  'company',
  /**
   * 学历。在这之前它只是一道硬门槛（够不够），不参与打分。
   *
   * 那样丢掉了两个方向的信息：JD 要大专而你是硕士，你比要求高一截，
   * 这该加分；JD 要硕士而你是本科，沉底之外还该看差多少 ——
   * 差一级和差两级不是一回事。对校招和实习尤其要紧，那两档卡学历最狠。
   */
  'education',
]);
export type ScoreDimension = z.infer<typeof ScoreDimension>;

/** 你这一侧的参数。打分是「JD 对你」，不是「JD 好不好」。 */
export const RubricProfile = z
  .object({
    /**
     * 实习 / 校招 / 社招。它改的是打分口径，不是一个标签：
     * 前两者下「工作年限」这一维不适用，而且 JD 的招聘类型对不上要沉底。
     */
    /**
     * 职业域。默认计算机 —— 这个工具的默认值全是给写代码的人准备的，
     * 但求职这件事的骨架跟职业无关。换成别的域，改的只有
     * 「职能族有哪些、技能清单是什么、能拿出什么证据」，
     * 打分口径、责任等级、隐私闸门一律不动。
     *
     * 当前只实现了 `swe`；写一个没实现的值不会让事实库读不出来，
     * 会退回默认域（见 `domainOf`）。
     */
    domain: z.string().default('swe'),
    seeking: z.enum(['实习', '校招', '社招']).default('社招'),
    degree: z.enum(['大专', '本科', '硕士', '博士']).optional(),
    exp_years: z.number().min(0).optional(),
    cities: z.array(z.string()).default([]),
    accept_remote: z.boolean().default(true),
    /** 月薪下限：低于它就不考虑 */
    salary_floor_yuan: z.number().int().positive().optional(),
    /** 月薪目标：到这个数就给满分 */
    salary_target_yuan: z.number().int().positive().optional(),
    /** 你的技术栈。打分时和 JD 要求求交 */
    stack: z.array(z.string()).default([]),
    /**
     * 你要投的职能族（backend / sre / frontend / algo / data / qa / security / pm / architect …）。
     * 空数组表示不限。
     *
     * 这条比想象中重要：一个销售岗的 JD 里没有任何技术词，core_stack 会被判成
     * unknown 而排除出分母，剩下的通用维度碰巧都匹配 —— 于是它拿到 80 分排在你
     * 的后端岗前面。「未知不计入分母」这条原则在最重要的维度恰好未知时会失效，
     * 职能族就是补上这个洞的那道闸。
     */
    target_roles: z.array(z.string()).default([]),
    /** 能接受的作息，不在列表里的扣分 */
    acceptable_schedules: z.array(z.string()).default(['双休', '弹性']),
  })
  .strict();
export type RubricProfile = z.infer<typeof RubricProfile>;

export const Rubric = z
  .object({
    note: z.string().optional(),
    profile: RubricProfile,
    weights: z.record(ScoreDimension, z.number().min(0)).default({}),
    /**
     * 按招聘类型分档的权重。不写就三档共用上面那一套。
     *
     * 为什么要分档：实习、校招、社招看的根本不是同一组东西。
     * 在校找实习的人最在意「能不能不耽误上课」（地点、作息），
     * 技术栈深度反而是去了才学的；社招恰好相反，技术栈是硬通货，
     * 而地点和作息你已经能自己安排。三档共用一套权重的结果是
     * 其中两档的排序永远是将就的。
     *
     * 刻意做成可选而不是内置三套默认值去覆盖 `weights`：
     * 你写在 `weights` 里的数字是你自己的判断，程序不该在你选了
     * 「实习」之后悄悄换掉它。要分档就显式写出来，看得见也改得动。
     */
    weights_by_seeking: z
      .record(z.enum(['实习', '校招', '社招']), z.record(ScoreDimension, z.number().min(0)))
      .optional(),
    hard_gates: z
      .array(
        z.object({
          key: z.enum(['education', 'exp_years_min', 'salary_floor', 'role_family']),
          /** 容差：JD 要 5 年而你 4 年，slack=1 时仍算通过 */
          slack: z.number().min(0).default(0),
        }),
      )
      .default([]),
    caps: z
      .array(
        z.object({
          label: z.string().min(1),
          when: CapCondition,
          final_score_max: z.number().min(0).max(100),
          /** 部分条件需要阈值，如 outsourcing_likely 的 0.6 */
          threshold: z.number().optional(),
        }),
      )
      .default([]),
    /** 未知维度的处理。目前只允许一种 —— 记 0 分等于对信息披露少的岗位加负分。 */
    unknown_policy: z.literal('exclude_from_denominator').default('exclude_from_denominator'),
  })
  .strict();
export type Rubric = z.infer<typeof Rubric>;

export const DEFAULT_WEIGHTS: Record<ScoreDimension, number> = {
  core_stack: 40,
  experience: 15,
  salary: 15,
  location: 10,
  schedule: 10,
  company: 10,
  // 学历给 10：JD 写「学历不限」或者你没填学历时这一维不参与打分，
  // 所以它只在真的卡学历的岗位上起作用
  education: 10,
};
