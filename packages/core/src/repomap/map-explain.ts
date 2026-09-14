import type { CodeMap, MapDiagnostic, Visibility } from '@assit/contract';
import type { Db } from '../db/index.js';
import { complete } from '../models/complete.js';
import type { RepoScan } from './intersect.js';
import { mapPayload, skeletonMap, validateMap } from './map.js';

/**
 * 代码地图的解读层：**唯一调模型的一步**，而且它能做的事被限得很死。
 *
 * 模型拿到的是结构摘要（路径、模块名、import 边），要回答的只有一件事：
 * 「每个模块是干什么的、在哪一层」。它给不出新的模块，也连不出新的边 ——
 * 那些是 `analyzeStructure` 算出来的，不是讨论出来的。
 *
 * ## 修复回合
 *
 * 做法借自 archify（MIT）：校验器吐的不是「格式错误」，而是一份带
 * `supportedFixes` 的诊断。回给模型一句「不合法」，它只会换个花样再错一遍；
 * 回给它「模块 X 不存在，可选的是 A/B/C」，它下一轮就对了。
 *
 * 只修一轮。两轮还不对说明这个模型搞不定这件事，继续重试只是在
 * 烧钱烧时间，而骨架图本来就一直在那 —— 这条路径的底线是「没有模型也能出图」。
 */

const SYSTEM = `你在看一个代码仓库的**结构摘要**（目录、模块、import 依赖）。
你的任务只有一件：说清楚每个模块是干什么的、属于哪一层。

严格遵守：

1. **不要发明模块。** nodes 里的 id 只能从给定的模块列表里原样抄。
   模块划分是工具算出来的，不接受你的调整、合并或拆分。
2. **不要发明依赖。** edges 只能给已经存在的边加 label，不能新增。
   依赖关系来自 import 语句，不是来自你的推测。
3. **推不出来就写 unknown。** 你看到的是目录名和文件名，没有代码内容。
   从 \`internal/xyz\` 这种名字看不出它是干什么的，就老实写 unknown，
   不要根据常见项目结构去猜 —— 猜错的架构描述会在面试第二轮被拆穿。
4. sublabel 是一句话说清这个模块负责什么。同样，推不出来就填 null。
5. sources 里的路径只能从该模块的文件列表里选，最多 3 个，选最有代表性的。
   **拿不准就留空数组** —— 一条核不过的证据比没有证据糟得多。

kind 只能是：entry(入口) api(接口层) domain(业务逻辑) data(数据访问)
infra(基础设施) ui(前端) job(任务) test(测试) unknown(看不出来)

layer 是分层，0 在最上（入口 / 对外接口），数字越大越靠近底层设施，最大 5。
同一层的模块彼此不应该有依赖方向上的矛盾。

只输出 JSON，不要 markdown 代码块，不要解释。格式：
{
  "title": "一句话给这个项目起个标题",
  "nodes": [{"id":"模块路径","label":"短名","sublabel":"一句话职责"|null,
             "kind":"...","layer":0,"sources":[{"path":"文件路径"}]}],
  "edges": [{"from":"模块A","to":"模块B","label":"这条依赖在做什么"}]
}`;

export interface MapResult {
  map: CodeMap;
  /** 模型有没有真的参与。false = 只有骨架图 */
  explained: boolean;
  diagnostics: MapDiagnostic[];
  dropped: { nodes: string[]; edges: string[]; sources: string[] };
  provider: string | null;
  cacheHit: boolean;
  /** 修复回合跑了没有 */
  repaired: boolean;
}

function parseJson(raw: string): unknown {
  const cleaned = raw.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const a = cleaned.indexOf('{');
    const b = cleaned.lastIndexOf('}');
    if (a === -1 || b <= a) return null;
    try {
      return JSON.parse(cleaned.slice(a, b + 1));
    } catch {
      return null;
    }
  }
}

/** 把诊断拼成给模型看的修复提示。这就是 archify 那套 supportedFixes 的用法。 */
function repairPrompt(diags: MapDiagnostic[]): string {
  const L: string[] = ['你上一轮的输出有下面这些问题。只改这些地方，其余保持不变：', ''];
  for (const d of diags.slice(0, 20)) {
    L.push(`- [${d.code}] ${d.subject}：${d.message}`);
    for (const f of d.supportedFixes.slice(0, 12)) L.push(`    修法：${f}`);
  }
  L.push('');
  L.push('重新输出完整的 JSON。');
  return L.join('\n');
}

/**
 * 地图这一层用哪个敏感级。
 *
 * `map_visibility` 只能**单独放宽地图**，而且永远不会比仓库本身更宽松 ——
 * 没有这个下限的话，它就成了一个能绕开 `visibility` 的后门，
 * 而 `visibility` 是这套东西里最不该有后门的那个字段。
 */
export function mapVisibility(repo: { visibility: Visibility; map_visibility?: Visibility }): Visibility {
  const RANK: Record<Visibility, number> = { public: 0, private: 1, nda: 2 };
  const asked = repo.map_visibility;
  if (!asked) return repo.visibility;
  return RANK[asked] < RANK[repo.visibility] ? asked : repo.visibility;
}

export interface ExplainMapOptions {
  db?: Db | null;
  signal?: AbortSignal;
  now?: Date;
  /** 跳过模型，只要骨架图 */
  skeletonOnly?: boolean;
  maxTokens?: number;
}

export async function explainMap(scan: RepoScan, opts: ExplainMapOptions = {}): Promise<MapResult> {
  const skeleton = skeletonMap(scan, { now: opts.now });
  if (opts.skeletonOnly) {
    return {
      map: skeleton,
      explained: false,
      diagnostics: [],
      dropped: { nodes: [], edges: [], sources: [] },
      provider: null,
      cacheHit: false,
      repaired: false,
    };
  }

  const payload = mapPayload(scan);
  const visibility = mapVisibility(scan.repo);

  const first = await complete(
    {
      task: 'code_map',
      visibility,
      system: SYSTEM,
      prompt: payload.text,
      maxTokens: opts.maxTokens ?? 4000,
      temperature: 0,
    },
    { db: opts.db ?? null },
  );

  let draft = parseJson(first.text);
  let result = await validateMap(draft, scan, { now: opts.now, signal: opts.signal });
  let repaired = false;

  // 一轮修复。给它看诊断，而不是让它重猜。
  const errors = result.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length > 0) {
    repaired = true;
    const second = await complete(
      {
        task: 'code_map',
        visibility,
        system: SYSTEM,
        prompt: `${payload.text}\n\n---\n\n${repairPrompt(errors)}`,
        maxTokens: opts.maxTokens ?? 4000,
        temperature: 0,
        // 修复轮必须绕开缓存：prompt 变了缓存键也变，这里显式写出来是防止
        // 将来有人「优化」缓存键时把修复轮变成永远命中第一轮的结果
        noCache: true,
      },
      { db: opts.db ?? null },
    );
    const retryDraft = parseJson(second.text);
    const retry = await validateMap(retryDraft, scan, { now: opts.now, signal: opts.signal });
    // 只在确实变好时才采用第二轮 —— 修复把事情改砸了是有可能的
    const before = errors.length;
    const after = retry.diagnostics.filter((d) => d.severity === 'error').length;
    if (retry.map && after < before) {
      draft = retryDraft;
      result = retry;
    }
  }

  return {
    map: result.map ?? skeleton,
    explained: result.map !== null,
    diagnostics: result.diagnostics,
    dropped: result.dropped,
    provider: first.provider,
    cacheHit: first.cacheHit,
    repaired,
  };
}
