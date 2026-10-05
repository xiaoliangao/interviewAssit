import { Posting, type SeekingKind } from '@assit/contract';
import { BROWSER_UA, fetchJson, type FetchOptions } from './_shared/http.js';
import type { CollectOptions, CollectResult } from './platforms.js';

/**
 * 国内大厂自建招聘站的公开接口（DESIGN §4.1 通道 A2）。
 *
 * 这些站不用 Greenhouse，各建各的。但其中一部分的搜索接口完全公开：
 * 无需登录、无需凭据、无需签名。对这几家来说，写一个薄适配器远比
 * 接管浏览器划算 —— 零风控、可无人值守轮询、JD 是全文。
 *
 * 加一家 = 加一个函数 + registry 里一行。 不要把不同站的参数往同一个
 * 配置结构里塞，各站的分页、城市码、字段命名毫无共性，强行统一只会得到
 * 一堆 if。
 *
 * 打不通的（百度 illegal-visit、网易 500、美团/京东/小米 SSR）不在这里硬试，
 * 它们在 registry 里标 `needs_cdp`，等通道 B。逆向签名不是这个项目做的事。
 */

const now = (): string => new Date().toISOString();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function push(
  raw: unknown,
  postings: Posting[],
  rejected: CollectResult['rejected'],
  label: string,
): void {
  const r = Posting.safeParse(raw);
  if (r.success) {
    postings.push(r.data);
    return;
  }
  rejected.push({
    reason: `${label}: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`,
    sample: JSON.stringify(raw).slice(0, 200),
  });
}

/** 「两年以上工作经验」→ 2。认不出来就返回 null，不猜。 */
const CN_NUM: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};
export function parseExpYears(text: string | null | undefined): number | null {
  if (!text) return null;
  if (/应届|实习|不限|无经验/.test(text)) return 0;
  const arabic = text.match(/(\d+)\s*年/);
  if (arabic) return Number(arabic[1]);
  const cn = text.match(/([零一二两三四五六七八九十])\s*年/);
  if (cn) return CN_NUM[cn[1]!] ?? null;
  return null;
}

export interface PortalOptions extends CollectOptions {
  keywords?: string[];
  cities?: string[];
  pages?: number;
  /** 见 sources.ts 的 browser_ua：由配置传进来，适配器自己不做这个决定 */
  browserUa?: boolean;
  /**
   * 招聘类型，取自 rubric 的 profile.seeking。实习和校招在这两家都是**另一个站**
   * （腾讯 join.qq.com、字节 /campus），不是同一个接口加个参数 —— 不传按社招走老路
   */
  hire?: SeekingKind;
}

/**
 * 多城市岗位落哪一个：按**你列的顺序**找第一个它也有的城市，都对不上就取它列的第一个。
 * 按站点的顺序找的话，「深圳 北京 上海 … 杭州」这种挂牌永远落在上海，哪怕你把杭州写在前面
 */
function pickCity(listed: string[], wanted: string[] | undefined): string | null {
  const clean = listed.map((c) => c.replace(/总部$/, '').trim()).filter(Boolean);
  for (const w of wanted ?? []) {
    const hit = clean.find((c) => c.includes(w));
    if (hit) return hit;
  }
  return clean[0] ?? null;
}

function net(opts: PortalOptions): FetchOptions {
  return {
    timeoutMs: opts.timeoutMs,
    retries: opts.retries,
    backoffBaseMs: opts.backoffBaseMs,
    fetchImpl: opts.fetchImpl,
    userAgent: opts.browserUa ? BROWSER_UA : undefined,
  };
}

// ── 腾讯 ───────────────────────────────────────────────────────────────────
//
// careers.tencent.com/tencentcareer/api/post/Query —— 公开 GET，零凭据。
// 实测（2026-09-12）连 timestamp 参数都可以不带。
//
// 唯一的麻烦：列表只给 Responsibility（岗位职责），不给 Requirement（任职要求）。
// 而任职要求才是打分真正要看的那一半（技术栈、年限都在里面）。
// 所以必须逐条打一次详情接口。串行 + 间隔，别并发。

interface TxPost {
  PostId: string;
  RecruitPostName: string;
  LocationName?: string;
  CategoryName?: string;
  ProductName?: string;
  BGName?: string;
  Responsibility?: string;
  PostURL?: string;
  RequireWorkYearsName?: string;
  LastUpdateTime?: string;
}

const TX_API = 'https://careers.tencent.com/tencentcareer/api/post';

export async function collectTencent(opts: PortalOptions = {}): Promise<CollectResult> {
  if (opts.hire === '实习' || opts.hire === '校招') return collectTencentCampus(opts.hire, opts);
  const keywords = opts.keywords?.length ? opts.keywords : [''];
  const pages = opts.pages ?? 3;
  const limit = opts.limit ?? 200;
  const interval = opts.intervalMs ?? 700;

  const postings: Posting[] = [];
  const rejected: CollectResult['rejected'] = [];
  const seen = new Set<string>();
  let fetched = 0;

  outer: for (const kw of keywords) {
    for (let page = 1; page <= pages; page++) {
      const url =
        `${TX_API}/Query?keyword=${encodeURIComponent(kw)}` +
        `&pageIndex=${page}&pageSize=10&language=zh-cn&area=cn`;
      const data = await fetchJson<{ Code?: number; Data?: { Count?: number; Posts?: TxPost[] } }>(
        url,
        net(opts),
      );
      const posts = data.Data?.Posts ?? [];
      fetched += posts.length;
      if (posts.length === 0) break; // 翻到底了，不用把 pages 跑满

      for (const p of posts) {
        if (seen.has(p.PostId)) continue;
        seen.add(p.PostId);
        if (opts.cities?.length && !opts.cities.some((c) => (p.LocationName ?? '').includes(c))) {
          continue;
        }

        await sleep(interval);
        const detail = await fetchJson<{ Data?: TxPost & { Requirement?: string } }>(
          `${TX_API}/ByPostId?postId=${encodeURIComponent(p.PostId)}&language=zh-cn`,
          net(opts),
        ).catch(() => null);

        const resp = (detail?.Data?.Responsibility ?? p.Responsibility ?? '').trim();
        const req = (detail?.Data?.Requirement ?? '').trim();
        // 只有职责没有要求的岗位照收，但 JD 会明显偏短 —— coverage 会如实反映这件事，
        // 不用在这里兜底编一段。
        // 所属产品 / BG 放进 JD 抬头，不拼进 title。
        // 拼进去会出两个问题：① 职能分类器把 ProductName 里的词当成职位词 ——
        // 实测「NQF-手游小程序 · QQ 经典农场服务器开发工程师」因为「小程序」
        // 被判成 frontend，而它是个服务器岗；② title 进 identity_key 参与去重，
        // 同一个岗位换个产品线挂牌就会被当成两个。
        const ctx = [p.BGName && `事业群：${p.BGName}`, p.ProductName && `所属产品：${p.ProductName}`]
          .filter(Boolean)
          .join('　');
        const jd = [ctx, resp && `岗位职责\n${resp}`, req && `任职要求\n${req}`]
          .filter(Boolean)
          .join('\n\n');
        if (!jd) {
          rejected.push({ reason: `腾讯 ${p.PostId} 详情里没有 JD 正文` });
          continue;
        }

        const years = parseExpYears(detail?.Data?.RequireWorkYearsName ?? p.RequireWorkYearsName);
        push(
          {
            platform: 'tencent',
            platform_job_id: p.PostId,
            // 站点自己返回的是 http://，统一升到 https
            url: (p.PostURL ?? `https://careers.tencent.com/jobdesc.html?postId=${p.PostId}`)
              .replace(/^http:/, 'https:'),
            company_name: '腾讯',
            title: p.RecruitPostName,
            city: p.LocationName ?? null,
            salary_raw: null, salary_min_yuan: null, salary_max_yuan: null, salary_months: null,
            jd_text: jd,
            apply_channel: 'form',
            // 年限是站点结构化字段给的，不是从 JD 正文里猜的 —— 所以是 explicit_jd
            attrs: years === null ? {} : { exp_years_min: { value: years, confidence: 'explicit_jd' } },
            collected_by: 'tencent@1',
            collected_at: now(),
          },
          postings,
          rejected,
          `腾讯 ${p.PostId}`,
        );
        if (postings.length >= limit) break outer;
      }
      opts.onProgress?.(postings.length, limit);
      await sleep(interval);
    }
  }
  return { postings, rejected, fetched };
}

// ── 腾讯校招站 ─────────────────────────────────────────────────────────────
//
// 社招站里没有实习和应届岗：Query 的 attrId=2/3 实测都返回 0（2026-10-04）。
// 它们在 join.qq.com，搜索和详情同样公开、零凭据，**默认 UA 就能打通**。
//
// 按「招聘项目」筛，参数是 projectMappingIdList —— 长得更像的 projectIdList
// 会被静默忽略，传什么都返回全部（实测）。项目号对着站点返回的 projectName 认的。

const TX_CAMPUS = 'https://join.qq.com/api/v1';
const TX_CAMPUS_PROJECTS: Record<'实习' | '校招', number[]> = {
  实习: [2, 20], // 应届实习、青云计划-实习生
  校招: [1, 14], // 应届毕业生、青云计划-应届生
};

interface TxCampusPost {
  postId: string;
  positionTitle: string;
  workCities?: string;
  projectName?: string;
  bgs?: string;
}

interface TxCampusDetail {
  title?: string;
  desc?: string;
  request?: string;
  internBonus?: string;
  /** 青云计划那类研究型岗位不填 desc / request，正文在这两栏（实测 2026-10-04） */
  topicDetail?: string;
  topicRequirement?: string;
  workCityList?: string[];
}

async function collectTencentCampus(hire: '实习' | '校招', opts: PortalOptions): Promise<CollectResult> {
  const keywords = opts.keywords?.length ? opts.keywords : [''];
  const pages = opts.pages ?? 3;
  const limit = opts.limit ?? 200;
  const interval = opts.intervalMs ?? 700;
  // 列表只要一个请求、不带正文，详情才一条一个请求。而杭州、上海这类城市只占结果的一成多 ——
  // 一页 20 条翻三页，筛完城市剩不下几个。接口收 100，就按 100 取
  const pageSize = 100;

  const postings: Posting[] = [];
  const rejected: CollectResult['rejected'] = [];
  const seen = new Set<string>();
  let fetched = 0;

  outer: for (const kw of keywords) {
    for (let page = 1; page <= pages; page++) {
      const data = await fetchJson<{ status?: number; data?: { count?: number; positionList?: TxCampusPost[] } }>(
        `${TX_CAMPUS}/position/searchPosition`,
        {
          ...net(opts),
          method: 'POST',
          body: JSON.stringify({
            projectMappingIdList: TX_CAMPUS_PROJECTS[hire],
            keyword: kw,
            bgList: [], workCountryType: 0, workCityList: [], recruitCityList: [], positionFidList: [],
            pageIndex: page, pageSize,
          }),
        },
      );
      const posts = data.data?.positionList ?? [];
      fetched += posts.length;
      if (posts.length === 0) break;

      for (const p of posts) {
        if (seen.has(p.postId)) continue;
        seen.add(p.postId);
        const listed = (p.workCities ?? '').split(/\s+/).filter(Boolean);
        if (opts.cities?.length && !listed.some((c) => opts.cities!.some((w) => c.includes(w)))) continue;

        await sleep(interval);
        const d = (await fetchJson<{ data?: TxCampusDetail }>(
          `${TX_CAMPUS}/jobDetails/getJobDetailsByPostId?postId=${encodeURIComponent(p.postId)}`,
          net(opts),
        ).catch(() => null))?.data;

        const duty = (d?.desc || d?.topicDetail || '').trim();
        const req = (d?.request || d?.topicRequirement || '').trim();
        const jd = [
          p.projectName && `招聘项目：${p.projectName}`,
          duty && `岗位职责\n${duty}`,
          req && `任职要求\n${req}`,
          d?.internBonus?.trim() && `加分项\n${d.internBonus.trim()}`,
        ].filter(Boolean).join('\n\n');
        if (!duty && !req) {
          rejected.push({ reason: `腾讯校招 ${p.postId} 详情里没有 JD 正文` });
          continue;
        }

        push(
          {
            platform: 'tencent',
            platform_job_id: p.postId,
            url: `https://join.qq.com/post_detail.html?postid=${p.postId}`,
            company_name: '腾讯',
            title: p.positionTitle,
            city: pickCity(d?.workCityList?.length ? d.workCityList : listed, opts.cities),
            salary_raw: null, salary_min_yuan: null, salary_max_yuan: null, salary_months: null,
            jd_text: jd,
            apply_channel: 'form',
            // 招聘类型取这条岗位自己挂的项目（「应届实习」「青云计划-应届生」），
            // 不取「我搜的是什么」—— 搜索条件是对结果的期望，不是对每一条的证明
            attrs: p.projectName
              ? { hire_type: { value: p.projectName.includes('实习') ? '实习' : '校招', confidence: 'explicit_jd' } }
              : {},
            collected_by: 'tencent-campus@1',
            collected_at: now(),
          },
          postings,
          rejected,
          `腾讯校招 ${p.postId}`,
        );
        if (postings.length >= limit) break outer;
      }
      opts.onProgress?.(postings.length, limit);
      if (posts.length < pageSize) break;
      await sleep(interval);
    }
  }
  return { postings, rejected, fetched };
}

// ── 字节跳动 ───────────────────────────────────────────────────────────────
//
// jobs.bytedance.com/api/v1/search/job/posts —— 公开 POST，零凭据，
// 而且列表就直出 JD 全文（description + requirement），不用翻详情。
//
// 一个坑：对非浏览器 UA 直接返回 405（实测确认是 UA，与 Referer 无关）。
// 所以需要 sources.yaml 里显式 browser_ua: true —— 见那里的注释。

interface BdPost {
  id: string;
  title: string;
  sub_title?: string | null;
  description?: string;
  requirement?: string;
  city_info?: { name?: string } | null;
  job_category?: { name?: string } | null;
  recruit_type?: { name?: string; parent?: { name?: string } } | null;
  code?: string;
}

// 这句会原样上屏（采集记录、连续失败那一行），所以不提文件、不讲原则：说清楚卡在哪、点哪里。
// 原则写在 sources.yaml 的注释和 DESIGN 里
export class BrowserUaRequired extends Error {
  constructor(public site: string) {
    super(`${site}只接受浏览器发出的请求。请在「订阅官网」中对它开启「使用浏览器 UA」。`);
    this.name = 'BrowserUaRequired';
  }
}

/**
 * 这个源不开浏览器 UA 就一定采不到（字节、飞书招聘对非浏览器 UA 返回 405）。
 * 「缺什么」那一行和自动采集都按它判 —— 2026-10-05 用户的字节源只开了启用、没开 UA，
 * 自动采集每一拍照跑、每一拍 405，攒成「连续失败，通常是网站改版所致」
 */
export function uaMissing(s: { platform: string; adapter?: string | null; browser_ua?: boolean | null; browserUa?: boolean | null }): boolean {
  const needs = s.platform === 'feishu' || (s.platform === 'api' && s.adapter === 'bytedance');
  return needs && !(s.browser_ua ?? s.browserUa);
}

// 校招和实习在 /campus 那个站：同一个搜索接口，靠请求头 website-path 区分站点
// （不带就是社招站，body 里的 portal_type 会被忽略），再用 recruitment_id_list 分
// 「实习 202 / 校招正式 201」。城市要传站点自己的码，码表从 filters 接口现取 ——
// 只在本地按城市名筛的话，五千多个实习岗翻三页也碰不到一个杭州的。
const BD_CAMPUS_RECRUITMENT: Record<'实习' | '校招', string> = { 实习: '202', 校招: '201' };

async function bytedanceCityCodes(opts: PortalOptions, cities: string[]): Promise<string[]> {
  if (!cities.length) return [];
  const cfg = await fetchJson<{ data?: { city_list?: { code: string; name: string }[] } }>(
    'https://jobs.bytedance.com/api/v1/config/job/filters/2',
    { ...net(opts), headers: { 'website-path': 'campus', referer: 'https://jobs.bytedance.com/campus/position' } },
  ).catch(() => null);
  const list = cfg?.data?.city_list ?? [];
  return list.filter((c) => cities.some((w) => c.name.includes(w))).map((c) => c.code);
}

export async function collectBytedance(opts: PortalOptions = {}): Promise<CollectResult> {
  if (!opts.browserUa) throw new BrowserUaRequired('字节跳动');
  const campus = opts.hire === '实习' || opts.hire === '校招' ? opts.hire : null;
  const site = campus ? 'campus' : 'experienced';
  // 码表取不到就不带城市码，照旧在本地按名字筛 —— 结果会少，但不会是别的城市
  const locationCodes = campus ? await bytedanceCityCodes(opts, opts.cities ?? []) : [];

  const keywords = opts.keywords?.length ? opts.keywords : [''];
  const pages = opts.pages ?? 3;
  const limit = opts.limit ?? 200;
  const pageSize = 20;
  const interval = opts.intervalMs ?? 700;

  const postings: Posting[] = [];
  const rejected: CollectResult['rejected'] = [];
  const seen = new Set<string>();
  let fetched = 0;

  outer: for (const kw of keywords) {
    for (let page = 0; page < pages; page++) {
      const data = await fetchJson<{ code?: number; message?: string; data?: { job_post_list?: BdPost[] } }>(
        'https://jobs.bytedance.com/api/v1/search/job/posts',
        {
          ...net(opts),
          method: 'POST',
          body: JSON.stringify({
            keyword: kw,
            limit: pageSize,
            offset: page * pageSize,
            job_category_id_list: [],
            location_code_list: locationCodes,
            ...(campus ? { recruitment_id_list: [BD_CAMPUS_RECRUITMENT[campus]] } : {}),
          }),
          headers: {
            referer: `https://jobs.bytedance.com/${site}/position`,
            ...(campus ? { 'website-path': 'campus' } : {}),
          },
        },
      );
      if (data.code !== 0) {
        rejected.push({ reason: `字节返回 code=${data.code}：${data.message ?? ''}` });
        break;
      }
      const posts = data.data?.job_post_list ?? [];
      fetched += posts.length;
      if (posts.length === 0) break;

      for (const p of posts) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        const city = p.city_info?.name ?? null;
        if (opts.cities?.length && !opts.cities.some((c) => (city ?? '').includes(c))) continue;

        const jd = [
          p.description?.trim() && `岗位职责\n${p.description.trim()}`,
          p.requirement?.trim() && `任职要求\n${p.requirement.trim()}`,
        ].filter(Boolean).join('\n\n');
        if (!jd) {
          rejected.push({ reason: `字节 ${p.id} 没有 JD 正文` });
          continue;
        }

        push(
          {
            platform: 'bytedance',
            platform_job_id: p.id,
            url: `https://jobs.bytedance.com/${site}/position/${p.id}/detail`,
            company_name: '字节跳动',
            title: [p.title, p.sub_title].filter(Boolean).join(' · '),
            city,
            salary_raw: null, salary_min_yuan: null, salary_max_yuan: null, salary_months: null,
            jd_text: jd,
            apply_channel: 'form',
            // 招聘类型取岗位自己的 recruit_type，不取「我搜的是什么」——
            // 搜索条件是对结果的期望，不是对每一条的证明
            attrs: bdHireType(p) ? { hire_type: { value: bdHireType(p)!, confidence: 'explicit_jd' } } : {},
            collected_by: campus ? 'bytedance-campus@1' : 'bytedance@1',
            collected_at: now(),
          },
          postings,
          rejected,
          `字节 ${p.id}`,
        );
        if (postings.length >= limit) break outer;
      }
      opts.onProgress?.(postings.length, limit);
      await sleep(interval);
    }
  }
  return { postings, rejected, fetched };
}

// ── 飞书招聘（一个适配器覆盖所有用它建官网的公司）──────────────────────────
//
// 字节自己的招聘站就是飞书招聘，所以接口一模一样：同一个 search/job/posts，同样要浏览器 UA。
// 差别只在三处：域名是 <租户>.jobs.feishu.cn；「站点路径」（website-path 头）是官网地址里
// 第一段（智谱是 index；有的公司校招另开一个 campus）；城市在 city_list 里而不是 city_info。
// 招聘类型的码（字节的 202 / 201）各租户不一样，所以按招聘类型筛在本地做，看每条自己的 recruit_type。

export interface FeishuSite {
  origin: string;
  tenant: string;
  sitePath: string;
}

/** 认不出来返回 null。只认 *.jobs.feishu.cn —— 别的域名就算长得像也不是这套接口 */
export function parseFeishuUrl(url: string): FeishuSite | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const m = u.hostname.match(/^([a-z0-9-]+)\.jobs\.feishu\.cn$/i);
  if (!m) return null;
  const first = u.pathname.split('/').filter(Boolean)[0];
  return { origin: `https://${u.hostname}`, tenant: m[1]!.toLowerCase(), sitePath: first || 'index' };
}

interface FeishuPost extends BdPost {
  city_list?: ({ name?: string } | null)[] | null;
}

export async function collectFeishu(
  site: { url: string; company: string },
  opts: PortalOptions = {},
): Promise<CollectResult> {
  const f = parseFeishuUrl(site.url);
  if (!f) throw new Error(`${site.url} 不是飞书招聘的官网地址（应当形如 https://<公司>.jobs.feishu.cn/index）`);
  if (!opts.browserUa) throw new BrowserUaRequired(site.company);

  const keywords = opts.keywords?.length ? opts.keywords : [''];
  const pages = opts.pages ?? 3;
  const limit = opts.limit ?? 200;
  const pageSize = 50;
  const interval = opts.intervalMs ?? 700;

  const postings: Posting[] = [];
  const rejected: CollectResult['rejected'] = [];
  const seen = new Set<string>();
  let fetched = 0;

  outer: for (const kw of keywords) {
    for (let page = 0; page < pages; page++) {
      const data = await fetchJson<{ code?: number; message?: string; data?: { job_post_list?: FeishuPost[] } }>(
        `${f.origin}/api/v1/search/job/posts`,
        {
          ...net(opts),
          method: 'POST',
          body: JSON.stringify({ keyword: kw, limit: pageSize, offset: page * pageSize }),
          headers: { 'website-path': f.sitePath, referer: `${f.origin}/${f.sitePath}/position` },
        },
      );
      if (data.code !== 0) {
        // -9000003 site not exist：站点路径不对。说人话，别让人对着一个错误码猜
        rejected.push({
          reason: data.code === -9000003
            ? `${site.company} 的官网上没有「${f.sitePath}」这个站，换一个官网地址（社招 / 校招常是两个站）`
            : `${site.company} 返回 code=${data.code}：${data.message ?? ''}`,
        });
        break;
      }
      const posts = data.data?.job_post_list ?? [];
      fetched += posts.length;
      if (posts.length === 0) break;

      for (const p of posts) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        const hire = bdHireType(p);
        // 只在岗位自己说了类型、而且和你要的对不上时才跳过 —— 没说的留着，交给打分去判
        if (opts.hire && hire && hire !== opts.hire) continue;
        const listed = [
          ...(p.city_list ?? []).map((c) => c?.name ?? ''),
          p.city_info?.name ?? '',
        ].filter(Boolean);
        if (opts.cities?.length && !listed.some((c) => opts.cities!.some((w) => c.includes(w)))) continue;

        const jd = [
          p.description?.trim() && `岗位职责\n${p.description.trim()}`,
          p.requirement?.trim() && `任职要求\n${p.requirement.trim()}`,
        ].filter(Boolean).join('\n\n');
        if (!jd) {
          rejected.push({ reason: `${site.company} ${p.id} 没有 JD 正文` });
          continue;
        }
        push(
          {
            platform: 'feishu',
            // 岗位 id 只在一个租户里唯一；带上租户，两家公司撞号也不会被当成同一个挂牌
            platform_job_id: `${f.tenant}:${p.id}`,
            url: `${f.origin}/${f.sitePath}/position/${p.id}/detail`,
            company_name: site.company,
            title: [p.title, p.sub_title].filter(Boolean).join(' · '),
            city: pickCity(listed, opts.cities),
            salary_raw: null, salary_min_yuan: null, salary_max_yuan: null, salary_months: null,
            jd_text: jd,
            apply_channel: 'form',
            attrs: hire ? { hire_type: { value: hire, confidence: 'explicit_jd' } } : {},
            collected_by: 'feishu@1',
            collected_at: now(),
          },
          postings,
          rejected,
          `${site.company} ${p.id}`,
        );
        if (postings.length >= limit) break outer;
      }
      opts.onProgress?.(postings.length, limit);
      if (posts.length < pageSize) break;
      await sleep(interval);
    }
  }
  return { postings, rejected, fetched };
}

function bdHireType(p: BdPost): SeekingKind | null {
  const name = p.recruit_type?.name ?? '';
  const parent = p.recruit_type?.parent?.name ?? '';
  if (name.includes('实习')) return '实习';
  if (parent.includes('校招')) return '校招';
  if (parent.includes('社招')) return '社招';
  return null;
}

export const PORTAL_ADAPTERS = {
  tencent: collectTencent,
  bytedance: collectBytedance,
} satisfies Record<string, (o: PortalOptions) => Promise<CollectResult>>;
