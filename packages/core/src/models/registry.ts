import { VIS_RANK, type Visibility } from '@assit/contract';
import type { Provider, ProviderSpec, Task } from './types.js';
import { anthropicProvider } from './providers/anthropic.js';
import { openaiProvider } from './providers/openai.js';
import { ollamaProvider } from './providers/ollama.js';
import { cliProvider } from './providers/cli.js';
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
 * 理由：这个上限不是偏好，是事实 —— api:* 和 cli:* 都会把内容发出这台机器。
 * 做成可配置项的结果是某天赶时间时把它调高，然后忘掉。
 */
export const DEFAULT_PROVIDERS: (ProviderSpec & { bin?: string; args?: string[] })[] = [
  {
    id: 'api:anthropic',
    kind: 'api',
    max_visibility: 'public',
    model: 'claude-sonnet-5',
    credential_ref: 'ANTHROPIC_API_KEY',
  },
  {
    id: 'cli:claude',
    kind: 'cli',
    max_visibility: 'public',
    model: 'cli-default',
    bin: 'claude',
    args: ['-p'],
  },
  {
    id: 'cli:codex',
    kind: 'cli',
    max_visibility: 'public',
    model: 'cli-default',
    bin: 'codex',
    args: ['exec'],
  },
  {
    id: 'local:ollama',
    kind: 'local',
    max_visibility: 'nda',
    model: process.env.ASSIT_OLLAMA_MODEL ?? 'qwen2.5-coder:7b',
  },
];

export function buildProvider(spec: ProviderSpec & { bin?: string; args?: string[] }): Provider {
  if (spec.kind === 'api') return anthropicProvider(spec);
  if (spec.kind === 'local') return ollamaProvider(spec);
  return cliProvider({ ...spec, bin: spec.bin ?? spec.id.split(':')[1]!, args: spec.args });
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
 * 用户的排在后面，所以**同 id 会覆盖内置的** —— 这是有意的：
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
 * code_analysis 首选本地，因为它的载荷天然可能是 private / nda。
 */
export const DEFAULT_ROUTES: Record<Task, { provider: string; fallback: string[] }> = {
  code_analysis: { provider: 'local:ollama', fallback: ['api:anthropic', 'cli:claude'] },
  // code_map 的载荷是**结构摘要**：路径、模块名、import 边，没有一行文件内容。
  // 这和 code_analysis 发脱敏源码不是一回事，所以它单独一条路由 ——
  // 但默认仍然本地优先，放宽是逐仓库的一次明确勾选，不是默认值。
  code_map: { provider: 'local:ollama', fallback: ['api:anthropic', 'cli:claude'] },
  resume_rewrite: { provider: 'api:anthropic', fallback: ['cli:claude', 'local:ollama'] },
  jd_extract: { provider: 'api:anthropic', fallback: ['cli:claude', 'local:ollama'] },
  interview_chat: { provider: 'api:anthropic', fallback: ['cli:claude', 'local:ollama'] },
  question_answer: { provider: 'api:anthropic', fallback: ['cli:claude', 'local:ollama'] },
  email_classify: { provider: 'local:ollama', fallback: ['api:anthropic'] },
};

/** 这两个任务的载荷天然可能是私有代码或私人邮件，本机接入点优先。 */
const LOCAL_FIRST: Task[] = ['code_analysis', 'code_map', 'email_classify'];

/**
 * 把用户配置插进路由表。
 *
 * 配了却用不上的接入点是个摆设，所以用户配的**排在内置的前面**；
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
