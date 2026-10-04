/**
 * 逐行差异，给人审提案用。
 *
 * 不引依赖：最长公共子序列，几十行到几百行的页面绰绰有余。
 * 长过上限就退成「整页替换」—— 那种规模的改动，逐行对比人也看不过来，
 * 而 O(n·m) 的表在几千行上会卡住 sidecar
 */
export interface DiffLine {
  op: 'same' | 'add' | 'del' | 'gap';
  text: string;
}

const MAX_LINES = 1500;

export function lineDiff(before: string, after: string, context = 2): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > MAX_LINES || b.length > MAX_LINES) {
    return [...a.map((t) => ({ op: 'del' as const, text: t })), ...b.map((t) => ({ op: 'add' as const, text: t }))];
  }
  const n = a.length;
  const m = b.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const raw: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { raw.push({ op: 'same', text: a[i]! }); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { raw.push({ op: 'del', text: a[i]! }); i++; }
    else { raw.push({ op: 'add', text: b[j]! }); j++; }
  }
  while (i < n) raw.push({ op: 'del', text: a[i++]! });
  while (j < m) raw.push({ op: 'add', text: b[j++]! });

  // 没变的长段折起来，只留改动前后各几行 —— 一页改了两句话，不该让人翻完整页去找
  const keep = raw.map((l, k) =>
    l.op !== 'same' || raw.slice(Math.max(0, k - context), k + context + 1).some((x) => x.op !== 'same'));
  const out: DiffLine[] = [];
  let skipped = 0;
  raw.forEach((l, k) => {
    if (keep[k]) {
      if (skipped > 0) { out.push({ op: 'gap', text: `（${skipped} 行没变）` }); skipped = 0; }
      out.push(l);
    } else {
      skipped += 1;
    }
  });
  if (skipped > 0) out.push({ op: 'gap', text: `（${skipped} 行没变）` });
  return out;
}
