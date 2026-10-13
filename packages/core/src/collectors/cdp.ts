import type { JobSource, SeekingKind, Posting } from '@assit/contract';
import type { LockKind } from '../guard/index.js';
import type { CapturedResponse } from './bridge/types.js';

/**
 * 通道 B · CDP 被动捕获（DESIGN §4.2 / §4.3）—— 接口先定下来，实现在 M2。
 *
 * 这个文件现在不干活。它存在的理由是：内核和 matcher 的边界画在哪，
 * 决定了第二个平台是「再写一遍」还是「填一个表」。先把这条线画死，
 * 后面 BOSS / 51job / 猎聘 / 智联就都是同一个形状。
 *
 * 内核（写一份，平台无关）：
 *   接管已登录 Chrome → 导航真实搜索页 → 滚动加载 → 在 Network 域旁听响应
 *   → 节奏控制 → 风控判定 → 归一化 → 入库
 *
 * 每平台（一小块，就是下面这个 SiteMatcher）：
 *   旁听哪些 URL、搜索页怎么拼、响应 JSON 怎么翻成 Posting、风控码是哪些
 *
 * 零注入。 工具不发任何请求，只读页面自己发出的那些。
 * 原因见 DESIGN §4.2：注入的 XHR 与页面自身请求特征不同，会被识别为异常环境。
 * 顺带解决了另外两件事 —— BOSS 的字体混淆是渲染层的，接口返回本来就是明文；
 * 51job 的 acw_sc__v2 / 瑞数动态参数 / HMAC 签名由页面 JS 自己算好，
 * 我们从头到尾不用面对它们。
 */

export type CdpSite = Extract<JobSource, { platform: 'cdp' }>['site'];

// CapturedResponse 定义在 bridge/types.ts —— 它描述的是「桥交回来的东西」，
// 属于桥那一侧的契约。这里只是转出去给 matcher 用。
export type { CapturedResponse };

export interface RiskVerdict {
  blocked: boolean;
  code?: number;
  reason?: string;
  /** 上哪种锁。读页面模式分得清登录墙和验证码；旁听模式按码判，不填 */
  lock?: LockKind;
}

/**
 * 风控判定：码表 + message 关键字兜底，两个都要。
 *
 * 只认码表的话，平台加一个新码就会被当成「登录失败」，于是你去反复重登 ——
 * 那恰恰是被限流时最糟的反应。关键字兜底是为了在码表过期时仍然能停下来。
 */
export const RISK_MESSAGE_KEYWORDS = [
  '环境存在异常', '访问频繁', '操作太频繁', '安全校验', '滑块', '验证',
] as const;

export function riskFromMessage(message: string | undefined | null): RiskVerdict {
  if (!message) return { blocked: false };
  const hit = RISK_MESSAGE_KEYWORDS.find((k) => message.includes(k));
  return hit ? { blocked: true, reason: `响应 message 命中「${hit}」` } : { blocked: false };
}

/**
 * 读页面模式（DESIGN §4.2 ⑤）：桥旁听不了网络时（macOS 的 WebKit），读渲染结果。
 *
 * 和旁听模式比，它多扛两件事 —— 选择器跟着前端改版走、薪资被字体混淆 ——
 * 所以每个平台的选择器集中放在 matcher 顶部一张表里，`parse*Dom` 认不出就抛，
 * 混淆的薪资记 null。它仍然是零注入：在页面里跑的只有「读」和「滚」。
 *
 * `listJs` / `detailJs` 在页面里跑，返回可 JSON 化的原始记录；`parse*Dom` 在 core 里把它
 * 翻成 Posting。分两半是因为前一半要在页面里跑（只能是字符串），后一半要能单测。
 */
/**
 * 开过详情页、拿到 JD 全文的那条 Posting，`collected_by` 以它结尾。
 * 再采到同一条时内核据此不重开详情、也不拿列表摘要盖掉全文
 */
export const DETAIL_SUFFIX = '+detail';

export interface DomMatcher {
  /** 这个 URL 是不是这个平台的岗位详情页；是就给出平台岗位 id，不是给 null */
  jobIdFromUrl(url: string): string | null;
  /** 这个 URL 是不是这个平台的站（首页、列表、详情都算） */
  isSite(url: string): boolean;
  /** 列表页「好了没有」：卡片、空结果、登录墙、风控弹层任一出现都算好了 —— 好了才读 */
  listReadyJs: string;
  listJs: string;
  /** 列表页原始记录 → Posting[]。认不出结构必须抛，并说清缺哪一项；页面在叫你登录时抛 LoginRequired */
  parseListDom(raw: unknown): Posting[];
  detailReadyJs: string;
  detailJs: string;
  /** 详情页原始记录 → 一条 Posting，`jd_text` 是 JD 全文，`collected_by` 以 DETAIL_SUFFIX 结尾 */
  parseDetailDom(raw: unknown): Posting;
  /** 页面级风控：跳到了登录 / 验证页，或者弹层里、认不出结构的正文里有风控关键字。没登录的页不算 */
  pageRisk(raw: unknown): RiskVerdict;
  /** 眼前这一页在讲哪个岗位：只读地址和一条链接，侧栏两秒问一次 */
  currentJs: string;
  /** currentJs 的结果 → 平台岗位 id。列表页右边嵌着详情时也认得出（地址里没有 id） */
  jobIdFromPage(raw: unknown): string | null;
}

export interface SiteMatcher {
  site: CdpSite;
  /** 人看的名字，用于日志和面板 */
  label: string;
  /** 搜索页 URL。内核导航到这里，然后滚动 —— 请求由页面自己发 */
  /** hire 来自 rubric 的 profile.seeking；站点没有对应筛选就忽略它 */
  searchUrl(keyword: string, city?: string, hire?: SeekingKind): string;
  /** 这个响应要不要收。只匹配岗位列表/详情接口，其余一概不碰 */
  matches(url: string): boolean;
  /**
   * 响应 → Posting。
   * 认不出来要抛异常，不许返回空数组。 静默产出半截数据比显式失败难查得多。
   */
  parse(res: CapturedResponse): Posting[];
  /** 该平台已知的风控码 */
  riskCodes: readonly number[];
  /** 先看码表，没命中再看 message 关键字 */
  risk(res: CapturedResponse): RiskVerdict;
  /** 读页面模式。没有它的平台在旁听不了网络的桥上采不了 */
  dom?: DomMatcher;
}

export class DomModeUnsupported extends Error {
  constructor(label: string, engine: string) {
    super(
      `${label} 还没有读页面模式，而这座桥（${engine}）旁听不了网络。\n` +
        '现在能用的替代：在岗位池里「粘贴岗位」，复制 JD 粘进来 —— 下游处理和自动采集完全一样。',
    );
    this.name = 'DomModeUnsupported';
  }
}

/**
 * 页面在叫你登录：认不出岗位结构，又看得见平台自己的「登录/注册」。
 * 不是风控，不上锁；开到登录页的那一页也不算首次采集（什么都没看到，确认它没有意义）
 */
export class LoginRequired extends Error {
  constructor(readonly label: string) {
    super(`${label}未登录。请在内置浏览器中登录后重试。`);
    this.name = 'LoginRequired';
  }
}

export class CdpNotImplemented extends Error {
  constructor(site: CdpSite) {
    super(
      `${site} 还没有 matcher。\n\n` +
        '现在就能用的替代：`assit ingest --from-clipboard`，复制 JD 粘进来，\n' +
        '去重、三态解析、打分、投递记录，下游处理和自动采集**完全一样**。',
    );
    this.name = 'CdpNotImplemented';
  }
}
