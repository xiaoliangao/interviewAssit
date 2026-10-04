import type { Db } from '../db/index.js';
import { pageRows, rawRows, readPage } from './pages.js';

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
  /** 没有任何一页链到它 */
  orphans: string[];
  /** 「出处」一节是空的 —— 多半是有人在外面手写的页 */
  noSources: string[];
  /** 还没整理过、也没有待看提案的原件 */
  rawPending: string[];
}

export function lintKb(db: Db): KbLint {
  const pages = pageRows(db);
  const slugs = new Set(pages.map((p) => p.slug));
  const inbound = new Map<string, number>();
  const brokenLinks: KbLint['brokenLinks'] = [];
  for (const p of pages) {
    for (const l of p.links) {
      if (l === p.slug) continue;
      if (slugs.has(l)) inbound.set(l, (inbound.get(l) ?? 0) + 1);
      else brokenLinks.push({ from: p.slug, to: l });
    }
  }
  const pending = new Set(
    (db.prepare("SELECT raw_id FROM kb_proposals WHERE status='pending' AND raw_id IS NOT NULL").all() as { raw_id: string }[])
      .map((r) => r.raw_id),
  );
  return {
    brokenLinks,
    // 只有一页的时候不叫孤页 —— 它没有可以被谁链
    orphans: pages.length > 1 ? pages.filter((p) => !inbound.get(p.slug)).map((p) => p.slug) : [],
    noSources: pages.filter((p) => (readPage(p.slug)?.quotes.length ?? 0) === 0).map((p) => p.slug),
    rawPending: rawRows(db).filter((r) => !r.ingestedAt && !pending.has(r.id)).map((r) => r.id),
  };
}
