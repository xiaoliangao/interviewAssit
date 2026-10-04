import { VIS_RANK, type Visibility } from '@assit/contract';
import type { Provider, ProviderSpec, Task } from './types.js';
import { anthropicProvider } from './providers/anthropic.js';
import { openaiProvider } from './providers/openai.js';
import { ollamaProvider } from './providers/ollama.js';
import {
  providerSpecOf,
  readProviderConfig,
  readProviderKey,
  type ProviderConfig,
  type ProviderEntry,
} from './config.js';

/**
 * provider 的 max_visibility 是硬编码 / 从 URL 推导的，设置页不提供放开的开关（plan §9.1）。
 *
 * 理由：这个上限不是偏好，是事实：api:* 会把内容发出这台机器。
 * 做成可配置项的结果是某天赶时间时把它调高，然后忘掉。
 */
/**
 * 内置接入点只剩本机的那一个。
 *
 * 原来这里还有一个 `api:anthropic`，它的 key 从环境变量 `ANTHROPIC_API_KEY` 读 ——
 * 于是只要你的 shell 里恰好设过那个变量，这个应用就凭空多出一个云端接入点，
 * 而你从没在界面上配过它。两个问题：
 *
 *   1. 和「凭据只进系统钥匙串」那条规矩直接冲突。环境变量会被子进程继承、
 *      会出现在 `ps e` 里、会被顺手 `env` 打印出来贴进 issue。
 *   2. 你不知道它在。路由挑中它、内容发出这台机器，而设置页上你一个接入点都没配。
 *
 * 云端要用就显式配一个，key 走钥匙串。本机的 ollama 留着：它不出这台机器，
 * 而且没装就只是不可用，不会悄悄把东西发出去。
 */
export const DEFAULT_PROVIDERS: ProviderSpec[] = [
  {
    id: 'local:ollama',
    kind: 'local',
    max_visibility: 'nda',
    model: process.env.ASSIT_OLLAMA_MODEL ?? 'qwen2.5-coder:7b',
  },
];

export function buildProvider(spec: ProviderSpec): Provider {
  return spec.kind === 'local' ? ollamaProvider(spec) : anthropicProvider(spec);
}

/** 用户在设置里配的接入点。key 每次现读钥匙串，不驻留在内存里的对象上。 */
export function buildUserProvider(e: ProviderEntry): Provider {
  const spec = providerSpecOf(e);
  const keyLoader = (): string | null => readProviderKey(e.id);
  return e.protocol === 'anthropic'
    ? anthropicProvider(spec, keyLoader)
    : openaiProvider(spec, keyLoader);
}

export function defaultRegistry(): Map<string, Provider> {
  return new Map(DEFAULT_PROVIDERS.map((s) => [s.id, buildProvider(s)]));
}

/**
 * 内置 + 用户配置。
 *
 * 用户的排在后面，所以同 id 会覆盖内置的 —— 这是有意的：
 * 你把自己的 `anthropic` 指到一个中转地址，就是想让所有走 anthropic 的调用都走那里。
 */
export function buildRegistry(cfg: ProviderConfig = readProviderConfig()): Map<string, Provider> {
  const m = defaultRegistry();
  for (const e of cfg.providers) {
    if (!e.enabled) continue;
    const p = buildUserProvider(e);
    m.set(p.spec.id, p);
  }
  return m;
}

/**
 * 默认路由。降级链里不满足 visibility 的会被路由层跳过，
 * 而不是「降级到一个弱一点的模型」——那是两回事。
 *
 * 这张表里只有本机接入点。云端那一格由你在设置里配的东西填 ——
 * `routesWithConfig` 会把用户配的插到前面，非本地优先的任务用它们打头。
 * 以前这里写死着 `api:anthropic`，而那个内置接入点已经去掉了
 * （它从环境变量读 key，等于凭空多出一个你没配过的云端出口）。
 */
export const DEFAULT_ROUTES: Record<Task, { provider: string; fallback: string[] }> = {
  code_analysis: { provider: 'local:ollama', fallback: [] },
  // code_map 的载荷是结构摘要：路径、模块名、import 边，没有一行文件内容。
  // 这和 code_analysis 发脱敏源码不是一回事，所以它单独一条路由 ——
  // 但默认仍然本地优先，放宽是逐仓库的一次明确勾选，不是默认值。
  code_map: { provider: 'local:ollama', fallback: [] },
  resume_rewrite: { provider: 'local:ollama', fallback: [] },
  jd_extract: { provider: 'local:ollama', fallback: [] },
  interview_chat: { provider: 'local:ollama', fallback: [] },
  question_answer: { provider: 'local:ollama', fallback: [] },
  email_classify: { provider: 'local:ollama', fallback: [] },
  // 不进 LOCAL_FIRST：输入是人审过的脱敏稿（private），用户配的云端接入点排前面 ——
  // 「接自己的 API key 就能用」正是这一步要的
  transcript_extract: { provider: 'local:ollama', fallback: [] },
  // 知识库与练习这四个同上：载荷默认 private（你上传的资料、你的自评和卡点），
  // 用户配的云端接入点排前面 —— 前提是那个接入点打开了「允许处理私有内容」，
  // 否则路由层跳过它；全都跳过就是 PrivacyBlocked，不会降级成发出去
  kb_ingest: { provider: 'local:ollama', fallback: [] },
  kb_quiz: { provider: 'local:ollama', fallback: [] },
  practice_digest: { provider: 'local:ollama', fallback: [] },
  md_extract: { provider: 'local:ollama', fallback: [] },
};

/** 这两个任务的载荷天然可能是私有代码或私人邮件，本机接入点优先。 */
const LOCAL_FIRST: Task[] = ['code_analysis', 'code_map', 'email_classify'];

/**
 * 把用户配置插进路由表。
 *
 * 配了却用不上的接入点是个摆设，所以用户配的排在内置的前面；
 * 组内保持用户在配置里的顺序 —— 那是他自己排的，别猜。
 *
 * 没填模型名的跳过：它连「测试连接」都过不了，排进链里只会让第一跳固定失败。
 */
export function routesWithConfig(
  cfg: ProviderConfig = readProviderConfig(),
): Record<Task, { provider: string; fallback: string[] }> {
  const specs = cfg.providers
    .filter((p) => p.enabled && p.model.trim())
    .map(providerSpecOf);
  if (specs.length === 0) return DEFAULT_ROUTES;

  const local = specs.filter((s) => s.kind === 'local').map((s) => s.id);
  const remote = specs.filter((s) => s.kind !== 'local').map((s) => s.id);

  const out = {} as Record<Task, { provider: string; fallback: string[] }>;
  for (const [task, r] of Object.entries(DEFAULT_ROUTES) as [Task, { provider: string; fallback: string[] }][]) {
    const mine = LOCAL_FIRST.includes(task) ? [...local, ...remote] : [...remote, ...local];
    const chain = [...new Set([...mine, r.provider, ...r.fallback])];
    out[task] = { provider: chain[0]!, fallback: chain.slice(1) };
  }
  return out;
}

export function canHandle(spec: ProviderSpec, visibility: Visibility): boolean {
  return VIS_RANK[visibility] <= VIS_RANK[spec.max_visibility];
}
