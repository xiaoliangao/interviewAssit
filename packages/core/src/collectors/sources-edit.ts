import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { SourcesFile, type JobSource } from '@assit/contract';
import type { Db } from '../db/index.js';
import { ensureDir, paths } from '../util/paths.js';
import { writeFileAtomic } from '../util/atomic.js';
import { loadSources, sourceHealth, type SourceHealth } from './run.js';
import { AgentBrowserCliBridge } from './bridge/index.js';
import { parseFeishuUrl } from './cn-portals.js';
import { SITE_MATCHERS } from './cdp-run.js';
import type { CdpSite } from './cdp.js';

/**
 * 采集源的增删改（`facts/sources.yaml`）。
 *
 * 在这之前这个文件只能手编：外壳有「采集」按钮，但没有任何办法看见
 * 自己配了哪几个源、加一个、或者把某个关掉 —— 于是「自定义源」这件事
 * 在图形界面里根本不存在。
 *
 * ## 改文件而不是改库
 *
 * `sources.yaml` 是真源（§11.4 那张表：配置类走文件，可 diff、可手编）。
 * 所以这里读的写的都是那个文件，数据库只提供健康度。
 *
 * ## 注释要留住
 *
 * 那个文件里的注释是有价值的 —— 「字节对非浏览器 UA 返回 405，改 browser_ua
 * 应该是你的一次明确决定」这种话，正是三个月后你想知道的。所以写回走
 * `parseDocument` 改节点，不是 `parse` 之后重新 `stringify`：后者会把
 * 整个文件的注释一次清空，而那是一次不可逆的、用户没要求过的删除。
 */

/**
 * 界面上编辑的那一份，扁平结构。
 *
 * 契约里的 `JobSource` 是六选一的 discriminated union，每一支字段都不一样。
 * 让它原样过调用面，生成器那边会产出一个没法填的 Swift 类型。
 * 所以调用面走这个扁平 DTO，**收窄成 union 这一步放在 core 里做** ——
 * 文件仍然是严格的，界面填错了在这里就被挡住并说清哪儿错了。
 */
export interface SourceDraft {
  id: string;
  platform: 'greenhouse' | 'lever' | 'ashby' | 'api' | 'cdp' | 'jsonld' | 'feishu';
  enabled: boolean;
  note?: string | null;
  /** greenhouse / ashby */
  board?: string | null;
  /** lever；jsonld 用它当公司名兜底 */
  company?: string | null;
  /** api：哪个自建站适配器 */
  adapter?: string | null;
  /** cdp：哪个要登录的平台 */
  site?: string | null;
  keywords?: string[];
  cities?: string[];
  pages?: number | null;
  /** api：用浏览器 UA 发请求 */
  browserUa?: boolean;
  /** jsonld：一批页面地址 */
  urls?: string[];
  /** feishu：官网地址（租户和站点路径都从它取） */
  url?: string | null;
}

export interface SourceRow extends SourceDraft {
  health: SourceHealth;
  /** 这条路要你先准备什么。能直接跑的就是空串 */
  needs: string;
}

export class BadSource extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'BadSource';
  }
}

export function sourcesFile(): string {
  return paths.sources;
}

// ── DTO ⟷ 契约 ─────────────────────────────────────────────────────────

function toDraft(s: JobSource): SourceDraft {
  const base = { id: s.id, platform: s.platform, enabled: s.enabled, note: s.note ?? null };
  switch (s.platform) {
    case 'greenhouse': return { ...base, board: s.board };
    case 'ashby': return { ...base, board: s.board };
    case 'lever': return { ...base, company: s.company };
    case 'api':
      return { ...base, adapter: s.adapter, keywords: s.keywords, cities: s.cities,
               pages: s.pages, browserUa: s.browser_ua };
    case 'cdp':
      return { ...base, site: s.site, keywords: s.keywords, cities: s.cities };
    case 'jsonld':
      return { ...base, urls: s.urls, company: s.company ?? null };
    case 'feishu':
      return { ...base, url: s.url, company: s.company, keywords: s.keywords, cities: s.cities,
               pages: s.pages, browserUa: s.browser_ua };
  }
}

/** 填了才写进文件。空值不落盘 —— 一个 `board: null` 会让下次读文件直接失败 */
function put(o: Record<string, unknown>, k: string, v: unknown): void {
  if (v === undefined || v === null || v === '') return;
  if (Array.isArray(v) && v.length === 0) return;
  o[k] = v;
}

function need(v: string | null | undefined, what: string): string {
  const t = (v ?? '').trim();
  if (!t) throw new BadSource(what);
  return t;
}

function toYamlObject(d: SourceDraft): Record<string, unknown> {
  const id = need(d.id, '采集源要有一个 id');
  if (!/^[a-z0-9][a-z0-9:._-]*$/i.test(id)) {
    throw new BadSource(`id 只能用字母、数字和 : . _ -（现在是「${id}」）`);
  }
  const o: Record<string, unknown> = { id, platform: d.platform, enabled: d.enabled };
  put(o, 'note', d.note);

  switch (d.platform) {
    case 'greenhouse':
    case 'ashby':
      o['board'] = need(d.board, 'Greenhouse / Ashby 要填 board —— 就是招聘页地址里公司那一段');
      break;
    case 'lever':
      o['company'] = need(d.company, 'Lever 要填 company —— jobs.lever.co/<这一段>');
      break;
    case 'api': {
      const a = need(d.adapter, '自建站要选一个适配器');
      if (a !== 'tencent' && a !== 'bytedance') {
        throw new BadSource(`没有叫「${a}」的适配器。加一家等于加一个适配器，不是在这里填参数`);
      }
      o['adapter'] = a;
      put(o, 'keywords', d.keywords);
      put(o, 'cities', d.cities);
      o['pages'] = Math.min(50, Math.max(1, d.pages ?? 3));
      if (d.browserUa) o['browser_ua'] = true;
      break;
    }
    case 'cdp': {
      const site = need(d.site, '要选一个平台');
      if (!['boss', '51job', 'liepin', 'zhaopin'].includes(site)) {
        throw new BadSource(`不认识的平台「${site}」`);
      }
      o['site'] = site;
      put(o, 'keywords', d.keywords);
      put(o, 'cities', d.cities);
      break;
    }
    case 'jsonld': {
      const urls = (d.urls ?? []).map((u) => u.trim()).filter(Boolean);
      if (!urls.length) throw new BadSource('至少要给一个页面地址');
      for (const u of urls) {
        if (!/^https?:\/\//i.test(u)) throw new BadSource(`这不像个网址：${u}`);
      }
      o['urls'] = urls;
      put(o, 'company', d.company);
      break;
    }
    case 'feishu': {
      const url = need(d.url, '要给飞书招聘的官网地址');
      if (!parseFeishuUrl(url)) throw new BadSource(`这不是飞书招聘的官网地址：${url}（应当形如 https://<公司>.jobs.feishu.cn/index）`);
      o['url'] = url;
      o['company'] = need(d.company, '要给公司名 —— 飞书招聘的接口不返回它');
      put(o, 'keywords', d.keywords);
      put(o, 'cities', d.cities);
      o['pages'] = Math.min(50, Math.max(1, d.pages ?? 3));
      if (d.browserUa) o['browser_ua'] = true;
      break;
    }
  }
  return o;
}

// ── 读 ──────────────────────────────────────────────────────────────────

/**
 * 这条源能不能直接跑，跑不了缺什么。
 *
 * 这句话必须在**点采集之前**说出来。以前要登录的那几个平台是点下去、
 * 等一会儿、再收到一句「找不到 agent-browser-cli」—— 而那时候你已经
 * 以为它在采了。
 */
function needsOf(d: SourceDraft): string {
  if (d.platform === 'cdp') {
    // 这份列表只给图形外壳看（CLI 不读它），而图形外壳走的是内置浏览器（DESIGN §4.2 ⑤）。
    // 内置浏览器旁听不了网络，所以没有读页面模式的平台在这里采不了 —— 要在点之前说
    const m = SITE_MATCHERS[d.site as CdpSite];
    if (!m?.dom) {
      return `内置浏览器还读不了${m?.label ?? d.site ?? '这个平台'}的页面，现在只有 BOSS 能采。这个平台的岗位先手动粘贴`;
    }
    return `要先在内置浏览器里登录${m.label}（岗位池「找岗位」那一页，BOSS 那一块点「打开 BOSS」）`;
  }
  if (d.platform === 'api' && d.adapter === 'bytedance' && !d.browserUa) {
    return '字节的接口对非浏览器 UA 直接返回 405 —— 要采就得打开「用浏览器 UA」';
  }
  if (d.platform === 'feishu' && !d.browserUa) {
    return '飞书招聘的接口对非浏览器 UA 直接返回 405 —— 要采就得打开「用浏览器 UA」';
  }
  return '';
}

export function listSources(db: Db): SourceRow[] {
  const sources = loadSources(sourcesFile());
  const health = new Map(sourceHealth(db, sources).map((h) => [h.sourceId, h]));
  return sources.map((s) => {
    const d = toDraft(s);
    return {
      ...d,
      needs: needsOf(d),
      health: health.get(s.id) ?? {
        sourceId: s.id, platform: s.platform, lastRunAt: null, lastOkAt: null,
        consecutiveFailures: 0, lastError: null, totalJobs: 0,
      },
    };
  });
}

// ── 写 ──────────────────────────────────────────────────────────────────

const EMPTY_FILE = `# 岗位采集源。三类，风险递增。
#
#   ATS（greenhouse / lever / ashby / jsonld）  公开无登录，零风险
#   api / feishu                               大厂自建站、飞书招聘官网的公开接口，零风险
#   cdp                                        要登录的平台（BOSS / 51job / 猎聘 / 智联）
#                                              接管你自己的浏览器被动旁听，有平台风险
#
# 这个文件可以手编，也可以在岗位池里改。手写的注释会保留。

sources: []
`;

function readDoc(file: string): YAML.Document.Parsed {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : EMPTY_FILE;
  const doc = YAML.parseDocument(text);
  if (doc.errors.length) {
    throw new BadSource(`sources.yaml 读不了：${doc.errors[0]!.message}`);
  }
  if (!doc.has('sources') || doc.get('sources') === null) {
    doc.set('sources', doc.createNode([]));
  }
  return doc;
}

/** 落盘前先按契约校验整份文件 —— 不让一次编辑把文件写成下次读不回来的样子 */
function commit(doc: YAML.Document.Parsed, file: string): void {
  const parsed = SourcesFile.safeParse(doc.toJS());
  if (!parsed.success) {
    throw new BadSource(
      parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('；'),
    );
  }
  ensureDir(path.dirname(file));
  writeFileAtomic(file, String(doc));
}

export function saveSource(draft: SourceDraft, file = sourcesFile()): void {
  const obj = toYamlObject(draft);
  const doc = readDoc(file);
  const seq = doc.get('sources') as YAML.YAMLSeq;
  const items = seq.items as YAML.YAMLMap[];
  const at = items.findIndex((m) => String(m?.get?.('id') ?? '') === obj['id']);
  const node = doc.createNode(obj) as YAML.YAMLMap;
  if (at >= 0) {
    // 保留这一条原来挂着的注释 —— 它多半写着「为什么当初这么配」
    node.comment = items[at]!.comment;
    node.commentBefore = items[at]!.commentBefore;
    seq.items[at] = node;
  } else {
    seq.items.push(node);
  }
  commit(doc, file);
}

/**
 * 采集目标里属于这个文件的两项：搜什么词、多久自动跑一次。
 *
 * 新加的两段放在 `sources:` 前面 —— 打开文件第一眼看到的应该是「我在找什么」，
 * 而不是一长串源的配置。已经有的就原地改，挂着的注释不动。
 */
export function saveTargetAndSchedule(
  input: { keywords: string[]; everyHours: number },
  file = sourcesFile(),
): void {
  const keywords = [...new Set(input.keywords.map((k) => k.trim()).filter(Boolean))];
  const hours = Math.max(0, Math.min(168, Math.round(input.everyHours)));
  const doc = readDoc(file);
  for (const key of ['schedule', 'target'] as const) {
    if (doc.has(key)) continue;
    const pair = doc.createPair(key, {});
    (doc.contents as YAML.YAMLMap).items.unshift(pair as YAML.Pair<YAML.Scalar, YAML.YAMLMap>);
  }
  doc.setIn(['target', 'keywords'], doc.createNode(keywords));
  doc.setIn(['schedule', 'every_hours'], hours);
  commit(doc, file);
}

export function removeSource(id: string, file = sourcesFile()): void {
  const doc = readDoc(file);
  const seq = doc.get('sources') as YAML.YAMLSeq;
  const items = seq.items as YAML.YAMLMap[];
  const at = items.findIndex((m) => String(m?.get?.('id') ?? '') === id);
  if (at < 0) throw new BadSource(`没有叫「${id}」的采集源`);
  seq.items.splice(at, 1);
  commit(doc, file);
}

export function setSourceEnabled(id: string, on: boolean, file = sourcesFile()): void {
  const doc = readDoc(file);
  const seq = doc.get('sources') as YAML.YAMLSeq;
  const hit = (seq.items as YAML.YAMLMap[]).find((m) => String(m?.get?.('id') ?? '') === id);
  if (!hit) throw new BadSource(`没有叫「${id}」的采集源`);
  hit.set('enabled', on);
  commit(doc, file);
}

// ── 浏览器桥 ────────────────────────────────────────────────────────────

export interface BridgeStatus {
  ok: boolean;
  detail: string;
  /** 装它的那一步。界面照抄，不要在界面里另写一份 */
  install: string;
}

/**
 * 要登录的那几个平台走浏览器桥。这里只回答「它在不在」。
 *
 * 桥是运行期外部工具（agent-browser-cli，MIT），不是 npm 依赖 ——
 * 所以它不在的时候是常态，不是故障。给出的必须是下一步，不是一句「失败」。
 */
export async function probeBridge(): Promise<BridgeStatus> {
  const install =
    '装桥：npm i -g @sleepinsummer/agent-browser-cli，'
    + '然后在浏览器的扩展页打开开发者模式，加载它带的 tmwd_cdp_bridge。'
    + '不装也能用 —— 手动粘一份岗位描述，后面的处理完全一样。';
  try {
    const h = await new AgentBrowserCliBridge().health();
    return { ok: h.ok, detail: h.detail, install: h.ok ? '' : install };
  } catch (e) {
    return { ok: false, detail: (e as Error).message.slice(0, 300), install };
  }
}
