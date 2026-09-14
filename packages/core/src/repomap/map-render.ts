import { MAP_NODE_LABEL, type CodeMap, type MapNode } from '@assit/contract';

/**
 * 把地图渲染成一个**自包含的 HTML 文件**。
 *
 * 自包含不是洁癖：这张图的用途是面试前打开、面试中共享屏幕。
 * 一个依赖 CDN 的文件在会议室的网络里就是一张白页，而那时候你没有第二次机会。
 * 所以没有外链脚本、没有外链字体、没有构建步骤 —— 一个文件，双击就开。
 *
 * 布局是**算出来的**，不是模型给的：按 layer 分行，行内按文件数排。
 * archify 把布局交给 agent 判断（它的场景是人在描述一个系统），
 * 这里不需要 —— 我们有真实的依赖图，分层可以直接从它推。
 */

const KIND_COLOR: Record<string, string> = {
  entry: '#7c5cff',
  api: '#2f7df6',
  domain: '#12855f',
  data: '#b3701a',
  infra: '#6b7280',
  ui: '#c2407a',
  job: '#0d8a94',
  test: '#8a8f98',
  unknown: '#9aa0a6',
};

const NODE_W = 176;
const NODE_H = 58;
const GAP_X = 26;
const GAP_Y = 78;
const PAD = 28;

interface Placed extends MapNode {
  x: number;
  y: number;
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 分层。模型给了 layer 就用它；模型没跑（或者这个节点它没说到）时，
 * 按**入度**推一个：没人依赖你，你就在上面。
 *
 * 这个兜底很重要 —— 骨架图里所有 layer 都是 0，全堆成一行就等于没有图。
 */
function layerOf(map: CodeMap): Map<string, number> {
  const explicit = new Map<string, number>();
  const allZero = map.nodes.every((n) => n.layer === 0);
  if (!allZero) {
    for (const n of map.nodes) explicit.set(n.id, n.layer);
    return explicit;
  }
  const indeg = new Map<string, number>(map.nodes.map((n) => [n.id, 0]));
  for (const e of map.edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const max = Math.max(1, ...[...indeg.values()]);
  for (const n of map.nodes) {
    const d = indeg.get(n.id) ?? 0;
    // 0 入度在最上，入度最高的在最下，压进 0..4
    explicit.set(n.id, Math.min(4, Math.round((d / max) * 4)));
  }
  return explicit;
}

/**
 * 一行最多放几个。
 *
 * 不设上限的后果实测过：一个 27 个模块的仓库里有 18 个没人依赖，
 * 它们全落进同一层，画布拉到 3666px 宽 —— 不重叠、不出界、完全没法看。
 * 一张要在会议室共享屏幕上讲的图，宽度就是硬约束。
 */
const MAX_PER_ROW = 6;

function place(map: CodeMap): { nodes: Placed[]; width: number; height: number } {
  const layers = layerOf(map);
  const byLayer = new Map<number, MapNode[]>();
  for (const n of map.nodes) {
    const l = layers.get(n.id) ?? 0;
    (byLayer.get(l) ?? byLayer.set(l, []).get(l)!).push(n);
  }

  // 层内按文件数排，然后折成若干视觉行。折行不改变分层语义 ——
  // 同一层的模块仍然彼此相邻，只是换了行放。
  const rows: MapNode[][] = [];
  for (const [, group] of [...byLayer.entries()].sort((a, b) => a[0] - b[0])) {
    group.sort((a, b) => b.fileCount - a.fileCount || a.id.localeCompare(b.id));
    for (let i = 0; i < group.length; i += MAX_PER_ROW) rows.push(group.slice(i, i + MAX_PER_ROW));
  }

  const widest = Math.max(1, ...rows.map((r) => r.length));
  const width = PAD * 2 + widest * NODE_W + (widest - 1) * GAP_X;

  const nodes: Placed[] = [];
  rows.forEach((row, ri) => {
    const rowW = row.length * NODE_W + (row.length - 1) * GAP_X;
    const x0 = (width - rowW) / 2;
    row.forEach((n, ci) => {
      nodes.push({ ...n, x: x0 + ci * (NODE_W + GAP_X), y: PAD + ri * (NODE_H + GAP_Y) });
    });
  });
  const height = PAD * 2 + rows.length * NODE_H + Math.max(0, rows.length - 1) * GAP_Y;
  return { nodes, width, height };
}

function edgePath(a: Placed, b: Placed): string {
  const ax = a.x + NODE_W / 2;
  const bx = b.x + NODE_W / 2;
  // 同一行的边走下方绕行，避免直接穿过中间的框
  if (Math.abs(a.y - b.y) < 1) {
    const y = a.y + NODE_H;
    const dip = y + 26;
    return `M ${ax} ${y} C ${ax} ${dip}, ${bx} ${dip}, ${bx} ${y}`;
  }
  const [top, bot] = a.y < b.y ? [a, b] : [b, a];
  const ty = top.y + NODE_H;
  const by = bot.y;
  const tx = top.x + NODE_W / 2;
  const bxx = bot.x + NODE_W / 2;
  const mid = (ty + by) / 2;
  return `M ${tx} ${ty} C ${tx} ${mid}, ${bxx} ${mid}, ${bxx} ${by}`;
}

function sourceLink(map: CodeMap, p: string, line?: number): string {
  const label = esc(line ? `${p}:${line}` : p);
  if (map.repo.link_mode !== 'web' || !map.repo.web_url || !map.repo.revision) {
    // 私有仓库不生成外链（archify 的 local-only）。路径照样写出来 ——
    // 你在本机 `git show <sha>:<path>` 就能打开。
    return `<code>${label}</code>`;
  }
  const href = `${map.repo.web_url}/blob/${map.repo.revision}/${p}${line ? `#L${line}` : ''}`;
  return `<a href="${esc(href)}" target="_blank" rel="noreferrer noopener"><code>${label}</code></a>`;
}

export function renderMapHtml(map: CodeMap): string {
  const { nodes, width, height } = place(map);
  const pos = new Map(nodes.map((n) => [n.id, n]));
  const unidentified = new Set(map.unidentified);

  const paths = map.edges
    .map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return '';
      const w = Math.min(3, 1 + Math.log2(Math.max(1, e.weight)) / 2);
      const title = esc(`${e.from} → ${e.to}（${e.weight} 处 import）${e.label ? ` · ${e.label}` : ''}`);
      return `<path d="${edgePath(a, b)}" stroke-width="${w.toFixed(2)}" marker-end="url(#ar)"><title>${title}</title></path>`;
    })
    .join('\n');

  const boxes = nodes
    .map((n) => {
      const c = KIND_COLOR[n.kind] ?? KIND_COLOR.unknown;
      const share =
        n.myShare === null ? '归因不可用' : `我改动占 ${(n.myShare * 100).toFixed(0)}%`;
      const tip = esc(
        [
          n.id,
          n.sublabel ?? '',
          `${n.fileCount} 文件${n.languages.length ? ` · ${n.languages.join(' ')}` : ''}`,
          share,
        ]
          .filter(Boolean)
          .join('\n'),
      );
      return `<g class="n${n.mine ? ' mine' : ''}" transform="translate(${n.x},${n.y})" data-id="${esc(n.id)}">
  <title>${tip}</title>
  <rect width="${NODE_W}" height="${NODE_H}" rx="7" style="--k:${c}"/>
  <rect class="kb" width="4" height="${NODE_H}" rx="2" style="--k:${c}"/>
  <text class="lb" x="13" y="22">${esc(n.label.slice(0, 22))}</text>
  <text class="sl" x="13" y="38">${esc((n.sublabel ?? MAP_NODE_LABEL[n.kind]).slice(0, 26))}</text>
  <text class="mt" x="13" y="51">${esc(`${n.fileCount} 文件`)}${n.myShare !== null && n.mine ? esc(` · 我 ${(n.myShare * 100).toFixed(0)}%`) : ''}</text>
</g>`;
    })
    .join('\n');

  const legend = [...new Set(map.nodes.map((n) => n.kind))]
    .map(
      (k) =>
        `<span class="lg"><i style="background:${KIND_COLOR[k] ?? KIND_COLOR.unknown}"></i>${esc(MAP_NODE_LABEL[k] ?? k)}</span>`,
    )
    .join('');

  const evidence = map.nodes
    .filter((n) => n.sources.length > 0)
    .map(
      (n) =>
        `<tr><td><b>${esc(n.label)}</b><div class="p">${esc(n.id)}</div></td><td>${n.sources
          .map((s) => sourceLink(map, s.path, s.line))
          .join('<br>')}</td></tr>`,
    )
    .join('');

  const attribNote =
    map.attribution === 'unavailable'
      ? '这份代码来自压缩包，<b>没有提交历史</b>：图上的结构是真的，但「哪块是你写的」算不出来 —— 不是 0%，是这份材料回答不了。'
      : `归因钉在 <code>${esc((map.repo.revision ?? '').slice(0, 8))}</code> 上。<b>加粗边框</b>的是归因认定你碰过的模块。`;

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(map.title)} · 代码地图</title>
<style>
:root{--bg:#fbfaf8;--fg:#1c1b19;--fg2:#5c5954;--fg3:#87837c;--rule:#e3e0da;--card:#fff;--edge:#b9b5ad}
@media (prefers-color-scheme:dark){:root{--bg:#171614;--fg:#eceae6;--fg2:#a8a49c;--fg3:#7d7972;--rule:#302e2a;--card:#1f1e1b;--edge:#4a4740}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);
  font:13px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
.wrap{max-width:1100px;margin:0 auto;padding:26px 22px 60px}
h1{font-size:17px;margin:0 0 3px}
.meta{color:var(--fg3);font-size:12px;margin:0 0 14px}
.note{background:var(--card);border:1px solid var(--rule);border-radius:8px;padding:9px 12px;
  font-size:12px;color:var(--fg2);margin:0 0 14px}
.legend{display:flex;gap:12px;flex-wrap:wrap;margin:0 0 10px;font-size:11px;color:var(--fg2)}
.lg{display:inline-flex;align-items:center;gap:5px}
.lg i{width:9px;height:9px;border-radius:2px;display:inline-block}
.canvas{background:var(--card);border:1px solid var(--rule);border-radius:10px;overflow:auto;padding:4px}
svg{display:block}
.n rect{fill:var(--card);stroke:var(--rule);stroke-width:1}
.n.mine rect{stroke:var(--k);stroke-width:2}
.n rect.kb{fill:var(--k);stroke:none}
.n text{font-size:11px;fill:var(--fg)}
.n .lb{font-weight:600;font-size:12px}
.n .sl{fill:var(--fg2)}
.n .mt{fill:var(--fg3);font-size:10px}
.n:hover rect{stroke:var(--k)}
path{fill:none;stroke:var(--edge)}
h2{font-size:13px;margin:22px 0 8px}
table{width:100%;border-collapse:collapse;font-size:12px}
td{padding:7px 8px;border-bottom:1px solid var(--rule);vertical-align:top}
.p{color:var(--fg3);font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}
a{color:inherit}
.un{color:var(--fg3);font-size:12px}
.un code{margin-right:8px}
</style></head><body><div class="wrap">
<h1>${esc(map.title)}</h1>
<p class="meta">${esc(map.repo.full_name)} · ${map.nodes.length} 个模块 · ${map.edges.length} 条依赖 · 生成于 ${esc(map.generated_at.slice(0, 16).replace('T', ' '))}</p>
<p class="note">${attribNote}</p>
<div class="legend">${legend}</div>
<div class="canvas">
<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
<defs><marker id="ar" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
<path d="M0 0 L8 4 L0 8 z" fill="var(--edge)" stroke="none"/></marker></defs>
${paths}
${boxes}
</svg>
</div>
${evidence ? `<h2>源码证据</h2><table>${evidence}</table>` : ''}
${
  map.unidentified.length
    ? `<h2>没能识别的模块（${map.unidentified.length}）</h2><p class="un">${map.unidentified
        .map((u) => `<code>${esc(u)}</code>`)
        .join('')}</p><p class="meta">看不出来就是看不出来。这些模块的结构和归因照样是真的，只是缺一句「它是干什么的」—— 你自己补比让模型猜准。</p>`
    : ''
}
${unidentified.size === map.nodes.length ? '<p class="meta">这是一张<b>骨架图</b>：模块、依赖、归因都算出来了，但没有跑解读。</p>' : ''}
</div></body></html>`;
}
