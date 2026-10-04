import { z } from 'zod';
import { tristate } from './common.js';
import { SeekingKind } from './profile.js';

/**
 * 采集器的统一输出契约（DESIGN §4.1）。
 * 每个平台一个采集模块，输出必须过这个 schema —— 契约测试锁住它，
 * 平台页面改版时是显式失败，而不是悄悄产出半截数据污染岗位池。
 */
export const JobAttrs = z
  .object({
    education: tristate(z.string()),
    exp_years_min: tristate(z.number()),
    work_schedule: tristate(z.string()),
    remote: tristate(z.string()),
    tech_stack: tristate(z.array(z.string())),
    headcount: tristate(z.number()),
    /**
     * 站点结构化字段直接给了招聘类型时才填（腾讯按招聘项目、字节按 recruit_type）。
     * 不填就由 JD 正文解析 —— 少了这一栏，它会在 schema 这一层被静默丢掉
     */
    hire_type: tristate(SeekingKind),
  })
  .partial();
export type JobAttrs = z.infer<typeof JobAttrs>;

export const Posting = z
  .object({
    platform: z.string().min(1),
    platform_job_id: z.string().min(1),
    url: z.string().optional(),
    company_name: z.string().min(1),
    title: z.string().min(1),
    city: z.string().nullable().default(null),
    /** 原始薪资串永远保留 —— 结构化解析可能出错，原文是唯一可回溯的东西 */
    salary_raw: z.string().nullable().default(null),
    salary_min_yuan: z.number().int().nullable().default(null),
    salary_max_yuan: z.number().int().nullable().default(null),
    salary_months: z.number().int().nullable().default(null),
    jd_text: z.string().min(1),
    apply_channel: z.enum(['chat', 'form', 'email', 'external', 'unknown']).default('unknown'),
    attrs: JobAttrs.default({}),
    collected_by: z.string().min(1),
    collected_at: z.string().min(1),
  })
  .strict();
export type Posting = z.infer<typeof Posting>;

/**
 * 忽略一个岗位的原因。**这是个枚举，不是自由文本。**
 *
 * 理由在消费方那里：`rubricReview()` 的 `reasonClusters` 是
 * `GROUP BY reason` —— 自由文本会聚成 N 个只有 1 条的簇，
 * 「你最常因为什么放弃一个岗位」这个问题就永远答不出来。
 * 而那正是这份数据存在的唯一目的（DESIGN §11.5：记了原因却没有消费方，
 * 就只是个垃圾桶）。
 *
 * 细节写进单独的备注字段，不要拼进 reason —— 拼进去就又聚不起来了。
 */
export const IgnoreReason = z.enum([
  '外包或驻场',
  '薪资不合适',
  '技术栈不对口',
  '城市不合适',
  '通勤太远',
  '作息或加班',
  '公司本身不想去',
  '这家这类岗投过了',
  '其它',
]);
export type IgnoreReason = z.infer<typeof IgnoreReason>;
