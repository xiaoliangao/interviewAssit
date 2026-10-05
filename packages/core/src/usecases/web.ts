import fs from 'node:fs';
import path from 'node:path';
import type { Posting } from '@assit/contract';
import { preflight } from '../apply/index.js';
import { artifactPath } from '../artifacts.js';
import type { BrowserBridge } from '../collectors/bridge/types.js';
import { RiskTripped, SITE_MATCHERS } from '../collectors/cdp-run.js';
import { parseFeishuUrl } from '../collectors/cn-portals.js';
import { PORTAL_DETAIL_JS, applyPageOf, parsePortalDetail, portalPageOf, type PortalPage } from '../collectors/portal-page.js';
import { loadRegistry } from '../collectors/registry.js';
import { loadSources } from '../collectors/run.js';
import type { SiteMatcher } from '../collectors/cdp.js';
import type { Db } from '../db/index.js';
import { trip } from '../guard/index.js';
import { ingestPosting } from '../jobs/ingest.js';
import { PostingDropped, isDropped, revivePosting } from '../jobs/manage.js';
import { jobDetail } from '../jobs/query.js';
import { adoptedFor } from '../resume/versions.js';
import { ensureDir, paths, todayLocal } from '../util/paths.js';
import { OUTLINE_JS, READ_LOCATION_JS } from '../web/scripts.js';
import { extraTech, versions, type Versions } from './context.js';
import { scoreAll } from './ingest.js';

/**
 * 内置浏览器侧栏的两件事（DESIGN §4.2 ⑤）：看清你眼前这一页、把它收进岗位池。
 *
 * 两件都只读你已经打开的那一页 —— 不开新页、不翻列表、不点任何按钮。
 * 所以它们不走 AccessGuard 的预算：预算管的是「工具替你开了几页」，而这一页是你自己开的。
 * 风控判定照做：页面要是已经在验证码上，照样上锁，自动采集随之停下。
 */

export interface WebPageContext {
  url: string;
  /** 认出来的平台（`boss`）。null = 不是认得的招聘站 */
  site: string | null;
  siteLabel: string | null;
  /** 是岗位详情页时，平台上的岗位 id */
  platformJobId: string | null;
  /** 池里的那一条。null = 还没收（或者这一页不是岗位详情） */
  job: {
    jobId: string;
    postingId: string;
    company: string;
    title: string;
    /** 当前打分规则下的分。没配规则、或者还没打分是 null —— 不拿旧版本的分冒充 */
    finalScore: number | null;
    cappedBy: string | null;
    unknownDims: string[];
    /** 池里这条有没有 JD 全文。只有列表摘要时，侧栏会提示可以收一下补全 */
    hasFullJd: boolean;
  } | null;
  /** 这一条挂牌投过。是「已经投了」不是「投过同类」 */
  applied: { id: string; sentAt: string } | null;
  /** 90 天内投过同公司同类岗（另一条挂牌）。提醒，不是禁止 */
  cooldown: { blocked: boolean; reason: string; daysAgo: number | null } | null;
  /**
   * 网站弹文件框时默认停在哪份简历上、助手上传哪一份：见 `uploadDefault`。
   * 路径只给外壳定位文件框用，界面上不印
   */
  resume: UploadResume | null;
  /** 在内置浏览器里替这个岗位填过、还没并进投递记录的网申表。记录投递时一并存档 */
  forms: number;
}

export interface WebIngestResult {
  jobId: string;
  postingId: string;
  /** new_job / merged_into_existing / jd_changed / unchanged */
  outcome: string;
  company: string;
  title: string;
  finalScore: number | null;
  jdChars: number;
  notes: string[];
}

function matcherFor(url: string): SiteMatcher | null {
  return Object.values(SITE_MATCHERS).find((m) => m?.dom?.isSite(url)) ?? null;
}

function versionsOrNull(): Versions | null {
  try {
    return versions();
  } catch {
    return null;
  }
}

export interface UploadResume {
  path: string;
  label: string;
  /** 是哪一版（resume_versions.id）：记投递时指回它，「这一句是从哪条经历要点来的」才查得到 */
  versionId: string | null;
  /** job = 为这个岗位定制、采用了的那一版；general = 采用的通用版；other = 为别的岗位定制的（最后的退路） */
  kind: 'job' | 'general' | 'other';
}

/**
 * 给这个岗位传哪份简历（2026-10-05 用户：「助手也要可以自动上传后面完善的 JD 定制化简历」）：
 * 为这个岗位定制并采用的那一版 → 采用的通用版（不挂岗位的）→ 最近采用的任何一版。
 * 只认采用过的、渲染出 PDF 的 —— 采用是「这一版就是要发出去的」那个人工动作，预览版、没出 PDF 的不传
 */
export function uploadDefault(db: Db, jobId: string | null): UploadResume | null {
  const pick = (where: string, ...args: unknown[]): { id: string; label: string; renderedSha256: string } | null =>
    (db.prepare(
      `SELECT id, label, rendered_sha256 renderedSha256 FROM resume_versions
        WHERE adopted_at IS NOT NULL AND rendered_sha256 IS NOT NULL ${where}
        ORDER BY adopted_at DESC LIMIT 1`,
    ).get(...args) as { id: string; label: string; renderedSha256: string } | undefined) ?? null;
  const forJob = jobId ? adoptedFor(db, jobId) : null;
  const tries: [UploadResume['kind'], { id: string; label: string; renderedSha256: string | null } | null][] = [
    ['job', forJob ? { id: forJob.id, label: forJob.label, renderedSha256: forJob.renderedSha256 ?? null } : null],
    ['general', pick('AND job_id IS NULL')],
    ['other', pick('')],
  ];
  for (const [kind, v] of tries) {
    if (!v?.renderedSha256) continue;
    const file = artifactPath(v.renderedSha256, 'resume.pdf');
    if (fs.existsSync(file)) return { path: file, label: v.label, versionId: v.id, kind };
  }
  return null;
}

export interface WebOutlineResult {
  /** 存在数据目录 out/ 下的那份文本 */
  path: string;
  lines: number;
  title: string;
}

/**
 * 把眼前这一页的结构（标签 / class / 短文本，不带正文）存成一份文本，给开发者对着写选择器。
 *
 * 不进库、不打分、不走预算 —— 读的是你自己开的这一页，和「收进岗位池」同一条边界。
 * 这是采集器跟着网站改版的正道：拿一份真实结构来改，而不是猜、也不是拿用户的账号去跑脚本
 */
export async function outline(bridge: BrowserBridge, tabId: string): Promise<WebOutlineResult> {
  const r = (await bridge.exec(tabId, OUTLINE_JS())) as { url?: string; title?: string; lines?: string[] } | null;
  const lines = r?.lines ?? [];
  const now = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${todayLocal(now)}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  // 同一秒存几页（自动投递跑完把每个申请页都存一份）：文件名带上站名，还重名就加序号 —— 以前后一页把前一页盖掉
  let host = '';
  try { host = new URL(r?.url ?? '').hostname.replace(/[^a-z0-9.-]/gi, ''); } catch { /* 地址读不出来就不带 */ }
  const base = `page-outline-${stamp}${host ? `-${host}` : ''}`;
  let file = path.join(ensureDir(paths.out), `${base}.txt`);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(paths.out, `${base}-${i}.txt`);
  fs.writeFileSync(file, [`# ${r?.title ?? ''}`, `# ${r?.url ?? ''}`, `# ${now.toString()}`, '', ...lines].join('\n') + '\n');
  return { path: file, lines: lines.length, title: r?.title ?? '' };
}

/**
 * 按标签页问：先读这一页在讲哪个岗位（地址，或者列表页右边那块详情的链接），再查池子。
 * 列表页上点另一张卡片时地址不变，只有这样才认得出右边换了岗位
 */
export async function contextForTab(db: Db, bridge: BrowserBridge, tabId: string): Promise<WebPageContext> {
  const cur = await currentOf(bridge, tabId);
  return context(db, cur.url, cur.jobId);
}

async function currentOf(bridge: BrowserBridge, tabId: string): Promise<{ url: string; m: SiteMatcher | null; jobId: string | null }> {
  const loc = (await bridge.exec(tabId, READ_LOCATION_JS)) as { url?: string } | null;
  const url = loc?.url ?? '';
  const m = matcherFor(url);
  if (!m?.dom) return { url, m: m ?? null, jobId: null };
  const jobId = m.dom.jobIdFromPage(await bridge.exec(tabId, m.dom.currentJs));
  return { url, m, jobId };
}

export function context(db: Db, url: string, pageJobId: string | null = null): WebPageContext {
  const m = matcherFor(url);
  const platformJobId = m?.dom?.jobIdFromUrl(url) ?? (m?.dom ? pageJobId : null);
  const base: WebPageContext = {
    url, site: m?.site ?? null, siteLabel: m?.label ?? null, platformJobId,
    job: null, applied: null, cooldown: null, resume: null, forms: 0,
  };
  if (!m) {
    // 认得的官网详情页（字节 / 腾讯 / 飞书招聘）：按地址里的岗位 id 认，池里没有也说得出「这是哪个岗位」，
    // 侧栏好给「收进岗位池」
    const portal = portalPageOf(url);
    if (portal) {
      const base2 = { ...base, site: portal.platform, siteLabel: portal.label, platformJobId: portal.platformJobId };
      const hit = db
        .prepare('SELECT id, job_id jobId FROM postings WHERE platform = ? AND platform_job_id = ?')
        .get(portal.platform, portal.platformJobId) as { id: string; jobId: string } | undefined;
      return hit ? withJob(db, base2, hit, true) : { ...base2, resume: uploadDefault(db, null) };
    }
    // 申请页（字节 / 飞书招聘的 /resume/<id>/apply）：地址里是同一个岗位 id，认出池里那条。
    // 不给「收进岗位池」（这一页上没有 JD），只为了上传这个岗位的定制简历、把填的表挂对岗位
    const apply = applyPageOf(url);
    if (apply) {
      const hit = db
        .prepare('SELECT id, job_id jobId FROM postings WHERE platform = ? AND platform_job_id = ?')
        .get(apply.platform, apply.platformJobId) as { id: string; jobId: string } | undefined;
      if (hit) return withJob(db, { ...base, site: apply.platform, siteLabel: '官网', platformJobId: apply.platformJobId }, hit, true);
    }
    // 别的官网页按挂牌的地址认：网申那一栏点「在官网上打开」开的就是这个地址。
    // 认出来照样给池里那条、投过没、冷却和「记录这次投递」—— 官网的投递也在这里点完回来记
    const p = postingByUrl(db, url);
    if (!p) return { ...base, resume: uploadDefault(db, null) };
    // 官网接口给的就是 JD 全文；侧栏「用这一页补全」只对 BOSS 的读页面模式有意义
    return withJob(db, { ...base, site: p.platform, siteLabel: '官网', platformJobId: p.platformJobId }, p, true);
  }
  if (!platformJobId) return { ...base, resume: uploadDefault(db, null) };

  const posting = db
    .prepare('SELECT id, job_id jobId, collected_by collectedBy FROM postings WHERE platform = ? AND platform_job_id = ?')
    .get(m.site, platformJobId) as { id: string; jobId: string; collectedBy: string | null } | undefined;
  if (!posting) return { ...base, resume: uploadDefault(db, null) };
  return withJob(db, base, posting, (posting.collectedBy ?? '').endsWith('+detail'));
}

/**
 * 按地址找挂牌。页面加载后地址常多一个结尾斜杠或少一段 #，所以比几种写法 ——
 * 只比写法，不比「像不像」：认错一页比认不出更糟，侧栏会把别家的分数和投递记录摆在这一页旁边
 */
function postingByUrl(db: Db, url: string): { id: string; jobId: string; platform: string; platformJobId: string } | null {
  if (!url.startsWith('http')) return null;
  const bare = url.split('#')[0]!;
  const forms = [...new Set([url, bare, bare.replace(/\/+$/, ''), bare.endsWith('/') ? bare : `${bare}/`])];
  const r = db.prepare(
    `SELECT id, job_id jobId, platform, platform_job_id platformJobId FROM postings
      WHERE url IN (${forms.map(() => '?').join(',')}) AND platform NOT IN ('boss', 'paste')
      ORDER BY collected_at DESC LIMIT 1`,
  ).get(...forms) as { id: string; jobId: string; platform: string; platformJobId: string } | undefined;
  return r ?? null;
}

function withJob(db: Db, base: WebPageContext, posting: { id: string; jobId: string }, hasFullJd: boolean): WebPageContext {
  const pre = preflight(db, { jobId: posting.jobId, postingId: posting.id });
  const v = versionsOrNull();
  const d = v ? jobDetail(db, v, posting.jobId) : null;
  return {
    ...base,
    job: {
      jobId: posting.jobId,
      postingId: posting.id,
      company: pre.company,
      title: pre.title,
      finalScore: d?.finalScore ?? null,
      cappedBy: d?.cappedBy ?? null,
      unknownDims: d?.unknownDims ?? [],
      hasFullJd,
    },
    applied: pre.alreadyApplied,
    cooldown: { blocked: pre.cooldown.blocked, reason: pre.cooldown.reason, daysAgo: pre.cooldown.daysAgo ?? null },
    resume: uploadDefault(db, posting.jobId),
    forms: (db.prepare('SELECT COUNT(*) n FROM form_fills WHERE job_id = ? AND application_id IS NULL')
      .get(posting.jobId) as { n: number }).n,
  };
}

/**
 * 读你眼前这一页 → 入库 → 打这一条的分。
 *
 * 只认岗位详情页：列表页上的卡片只有摘要，收进来会让人以为 JD 就这么三行。
 */
export async function ingestCurrent(db: Db, bridge: BrowserBridge, tabId: string): Promise<WebIngestResult> {
  const { url, m, jobId } = await currentOf(bridge, tabId);
  if (!m?.dom) {
    const portal = portalPageOf(url);
    if (!portal) {
      throw new Error('无法识别该页面的岗位。支持 BOSS 直聘、字节跳动、腾讯、美团、快手、B 站以及飞书招聘官网的岗位详情页。');
    }
    const company = portalCompany(portal);
    if (!company) {
      throw new Error('尚未识别该飞书招聘官网对应的公司。请先在「找岗位」中订阅该官网（填写公司名），再加入岗位池。');
    }
    return landPosting(db, parsePortalDetail(await bridge.exec(tabId, PORTAL_DETAIL_JS), portal, company), { revive: true });
  }
  // 独立详情页、或者列表页右边已经展开了一个岗位，都算；光有列表没展开不算
  if (!jobId) {
    throw new Error(`页面上没有打开的 ${m.label} 岗位。请在列表中点开一个岗位，右侧显示职位描述后再加入。`);
  }

  const raw = await bridge.exec(tabId, m.dom.detailJs);
  const risk = m.dom.pageRisk(raw);
  if (risk.blocked) {
    // 你眼前这一页已经在验证码上了：自动采集要跟着停，不然下一轮会一头撞上去
    trip(db, m.site, risk.lock ?? 'rate_limited', risk.reason ?? '未知');
    throw new RiskTripped(m.label, risk.reason ?? '未知');
  }
  return landPosting(db, m.dom.parseDetailDom(raw), { revive: true });
}

/** 飞书招聘的页面不报公司名：注册表认得这个租户就用它的，否则看订阅里有没有这一家 */
export function portalCompany(page: PortalPage): string | null {
  if (page.company) return page.company;
  if (!page.tenant) return null;
  try {
    const e = loadRegistry().find((x) => x.ats?.kind === 'feishu' && x.ats.token?.toLowerCase() === page.tenant);
    if (e) return e.name;
  } catch { /* 注册表坏了不挡这一步，往下看订阅 */ }
  try {
    for (const s of loadSources()) {
      if (s.platform === 'feishu' && parseFeishuUrl(s.url)?.tenant === page.tenant) return s.company;
    }
  } catch { /* 没有 sources.yaml 也是常态 */ }
  return null;
}

/** 入库、打这一条的分 —— BOSS、官网页、采集助手共用 */
/**
 * `revive`：这一下是你亲手收的（侧栏「收进岗位池」、手动录入）—— 删过时说的「别再收」作废。
 * 不是你亲手的（采集助手）碰到删过的就报 PostingDropped，不收
 */
export function landPosting(db: Db, p: Posting, opts: { revive?: boolean } = {}): WebIngestResult {
  if (opts.revive) revivePosting(db, p.platform, p.platform_job_id);
  else if (isDropped(db, p.platform, p.platform_job_id)) throw new PostingDropped(p.title);
  // 详情页只写城市、不写区，列表页写到区（BOSS）；官网详情页的城市也可能认不出。池里已经有这条挂牌时
  // 沿用它那个岗位的城市 —— 否则身份键对不上，入库会另建一个岗位、再把挂牌挪过去，同一个岗位在池里成了两条
  const prev = db
    .prepare(
      `SELECT j.city FROM postings x JOIN jobs j ON j.id = x.job_id
        WHERE x.platform = ? AND x.platform_job_id = ?`,
    )
    .get(p.platform, p.platform_job_id) as { city: string | null } | undefined;
  if (prev?.city && (!p.city || prev.city.startsWith(p.city))) p.city = prev.city;

  const r = ingestPosting(db, p, { extraTech: extraTech() });
  const notes = [...r.notes];
  let finalScore: number | null = null;
  try {
    const s = scoreAll(db, { jobId: r.jobId });
    finalScore = s.scored.find((x) => x.jobId === r.jobId)?.trace.final_score ?? null;
    // 已有同版本的分不重算，scored 里就没有它 —— 去库里读当前版本那一份
    if (finalScore === null) {
      const d = jobDetail(db, { profileVersion: s.profileVersion, rubricVersion: s.rubricVersion }, r.jobId);
      finalScore = d?.finalScore ?? null;
    }
  } catch (e) {
    // 入库已经成功了，打不上分不该让它看起来像失败
    notes.push(`评分失败：${(e as Error).message.split('\n')[0] ?? ''}`);
  }
  return {
    jobId: r.jobId,
    postingId: r.postingId,
    outcome: r.outcome,
    company: p.company_name,
    title: p.title,
    finalScore,
    jdChars: p.jd_text.length,
    notes,
  };
}
