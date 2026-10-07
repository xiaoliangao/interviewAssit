import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/index.js';
import { KB_FILES, kbPaths } from './layout.js';
import { extractLinks, linkResolver, pageRows, pageTargets, rawRows, readPage } from './pages.js';

/**
 * 知识库体检的确定性那一半（Karpathy 原文的 lint）。
 *
 * 原文里 lint 还要找「页面之间的矛盾、被新资料推翻的旧说法」—— 那要模型读，第一刀没做。
 * 这里先做不用模型就能算准的四件：断链、孤页、没出处的页、还没整理的原件。
 * 它们恰好也是最常见的：模型写页面时先链后补，补没补上只有这里看得见
 */
export interface KbLint {
  /** 链到了不存在的页面：[来自哪页, 链到哪] */
  brokenLinks: { from: string; to: string }[];
  /** 没有任何一页链到它（正文的 `[[链接]]`、frontmatter `sources` 里点名、根目录文档里的链接都算） */
  orphans: string[];
  /** 「出处」一节是空的、frontmatter 也没列出处、也不是资料摘要页或实体页 —— 多半是有人在外面手写的页 */
  noSources: string[];
  /** 还没整理过、也没有待看提案的原件 */
  rawPending: string[];
}

/**
 * 知识库根目录下那几份文档里的 `[[链接]]`：规则文件、你自己的规划之类。它们引用一页是真引用 ——
 * 用户的项目页只在规划和规则里被提到，wiki 里没有别的页该链它，不该算孤页。
 * index.md 和 log.md 不算：目录本来就列着每一页、日志记着动过的每一页，算上它们就不会再有孤页
 */
function rootDocLinks(): string[] {
  const root = kbPaths.root;
  if (!fs.existsSync(root)) return [];
  const skip = new Set([KB_FILES.index, KB_FILES.log].map((f) => f.toLowerCase()));
  const out: string[] = [];
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isFile() || !/\.md$/i.test(e.name) || skip.has(e.name.toLowerCase())) continue;
    try { out.push(...extractLinks(fs.readFileSync(path.join(root, e.name), 'utf8'))); } catch { /* 读不了就不算 */ }
  }
  return out;
}

export function lintKb(db: Db): KbLint {
  const pages = pageRows(db);
  const raws = rawRows(db);
  // 链接按 Obsidian 的认法找页：`[[TCP]]` 指的是 `concepts/TCP` 也算链上了
  const resolve = linkResolver(pages.map((p) => p.slug));
  const rawFiles = new Set(raws.map((r) => r.file));
  const inbound = new Map<string, number>();
  const brokenLinks: KbLint['brokenLinks'] = [];
  for (const p of pages) {
    // 断链只看正文：frontmatter `sources` 里对不上页的多半是原件名，不是一页没建的页
    for (const l of p.links) if (!resolve(l)) brokenLinks.push({ from: p.slug, to: l });
    for (const to of pageTargets(p, resolve, rawFiles)) inbound.set(to, (inbound.get(to) ?? 0) + 1);
  }
  for (const l of rootDocLinks()) {
    const to = resolve(l);
    if (to) inbound.set(to, (inbound.get(to) ?? 0) + 1);
  }
  const pending = new Set(
    (db.prepare("SELECT raw_id FROM kb_proposals WHERE status='pending' AND raw_id IS NOT NULL").all() as { raw_id: string }[])
      .map((r) => r.raw_id),
  );
  return {
    brokenLinks,
    // 只有一页的时候不叫孤页 —— 它没有可以被谁链
    orphans: pages.length > 1 ? pages.filter((p) => !inbound.get(p.slug)).map((p) => p.slug) : [],
    // frontmatter 里列了出处（别的工具建的 wiki 常这么写，列的是资料名）也算有出处；
    // 写着 source_url 的是一份资料的摘要页，它自己就是出处；实体页（一个工具、一家公司）的 homepage 是它的官方出处
    noSources: pages
      .filter((p) => {
        if (p.sources.length > 0) return false;
        const f = readPage(p.slug);
        return (f?.quotes.length ?? 0) === 0 && !f?.sourceUrl && !f?.homepage;
      })
      .map((p) => p.slug),
    rawPending: raws.filter((r) => !r.ingestedAt && !pending.has(r.id)).map((r) => r.id),
  };
}
