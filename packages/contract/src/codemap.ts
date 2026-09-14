import { z } from 'zod';

/**
 * 代码地图的类型化中间表示（IR）。
 *
 * 形状借自 archify（MIT，见 THIRD_PARTY_NOTICES）：一份 schema 校验过的
 * 类型化 IR，加一个会给出**可执行修法**的校验器。这两样凑在一起才有用 ——
 * 回给模型一句「格式错误」它只会换个花样再错一遍，回给它
 * 「节点 X 不在扫描结果里，可用的是 A/B/C」它下一轮就对了。
 *
 * ## 但有一处是反着来的
 *
 * archify 里拓扑是 agent 写的。这里不行。
 *
 * 模块划分和 import 边是**算得出来的事实**（`analyzeStructure`）。让模型
 * 再画一遍，得到的是一张每次都不一样、而且没法核验的图 —— 拿它去面试，
 * 讲到第二层就会被问穿。所以：
 *
 *   **节点和边一律来自扫描。模型只能贴标签、分类、分层、排序。**
 *   **它加不进一个框，也连不出一条线。**
 *
 * 校验器会逐个核对，这不是提示词里的一句请求，是代码里的一道闸门。
 */

/**
 * 节点类型。刻意留着 `unknown` 而且不许模型绕开它 ——
 * 「这个模块看不出是干什么的」是一个有用的答案，
 * 比硬塞一个 `service` 有用得多。
 */
export const MapNodeKind = z.enum([
  'entry',    // 入口：main / cmd / 路由注册
  'api',      // 对外接口层：handler、controller、gRPC service
  'domain',   // 业务逻辑与领域模型
  'data',     // 存储访问：DAO、repository、migration
  'infra',    // 基础设施：配置、日志、中间件、工具
  'ui',       // 前端 / 客户端
  'job',      // 定时任务、消息消费者
  'test',
  'unknown',
]);
export type MapNodeKind = z.infer<typeof MapNodeKind>;

export const MAP_NODE_LABEL: Record<MapNodeKind, string> = {
  entry: '入口',
  api: '接口层',
  domain: '业务逻辑',
  data: '数据访问',
  infra: '基础设施',
  ui: '前端',
  job: '任务',
  test: '测试',
  unknown: '未识别',
};

/**
 * 一条源码引用。
 *
 * 校验时会拿它去**钉死的那个 commit** 上核对（`git cat-file`），
 * 而不是核对当前工作区 —— 图上写的是「那一版长这样」，
 * 而工作区随时在变。行号也要核：指向一个 200 行文件的第 500 行，
 * 在面试里被点开就是当场社死。
 */
export const MapSource = z.object({
  /** 仓库相对 POSIX 路径。不接受绝对路径、`..`、反斜杠、`.git` */
  path: z.string().min(1).max(240),
  line: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
});
export type MapSource = z.infer<typeof MapSource>;

export const MapNode = z.object({
  /** 就是模块路径。**必须是扫描结果里的那一个**，模型编不出新的 */
  id: z.string().min(1),
  label: z.string().min(1),
  /** 一句话说清它是干什么的。推不出来就留 null，别编 */
  sublabel: z.string().nullable().default(null),
  kind: MapNodeKind,
  /** 分层：0 在最上（入口），数字越大越靠近底层设施 */
  layer: z.number().int().min(0).max(5),
  sources: z.array(MapSource).max(3).default([]),

  // ── 以下由扫描填，模型给的一律丢弃 ──────────────────────────────
  /** 归因认定你碰过 */
  mine: z.boolean(),
  /** 你的改动占比。**归因不可用时是 null，不是 0** */
  myShare: z.number().min(0).max(1).nullable(),
  fileCount: z.number().int().nonnegative(),
  languages: z.array(z.string()).default([]),
});
export type MapNode = z.infer<typeof MapNode>;

export const MapEdge = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  /** import 次数。来自扫描 */
  weight: z.number().int().positive(),
  /** 模型可以给这条边起个名（「下单请求」），但连不出新的边 */
  label: z.string().nullable().default(null),
});
export type MapEdge = z.infer<typeof MapEdge>;

export const CodeMap = z.object({
  schema_version: z.literal(1),
  repo: z.object({
    full_name: z.string().min(1),
    /**
     * 钉死的完整 commit SHA。证据都核到这一版上。
     * 压缩包导入的仓库没有 git，这里是 null —— 那时候一条 source 都不许出现。
     */
    revision: z.string().regex(/^[a-f0-9]{40}$/).nullable(),
    /** `local-only`：照常本地核验，但不生成任何外链。私有仓库用它 */
    link_mode: z.enum(['web', 'local-only']).default('local-only'),
    web_url: z.string().nullable().default(null),
  }),
  title: z.string().min(1),
  /** git：能算出「哪些是你写的」；unavailable：压缩包，算不出 */
  attribution: z.enum(['git', 'unavailable']),
  generated_at: z.string(),
  nodes: z.array(MapNode).min(1),
  edges: z.array(MapEdge).default([]),
  /** 模型没能分类的模块。**摆出来，不要藏** */
  unidentified: z.array(z.string()).default([]),
});
export type CodeMap = z.infer<typeof CodeMap>;

/**
 * 一条校验诊断。形状照搬 archify：`supportedFixes` 是给模型看的修法，
 * 不是给人看的错误文案 —— 这是模型能在第二轮收敛的原因。
 */
export interface MapDiagnostic {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  /** 出错的位置：JSON 指针风格 */
  subject: string;
  evidence?: Record<string, unknown>;
  supportedFixes: string[];
}
