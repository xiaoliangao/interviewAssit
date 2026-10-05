import { VIS_RANK, type Visibility } from '@assit/contract';
import { ALL_TASKS, type Provider, type ProviderSpec, type Task } from './types.js';
import { anthropicProvider } from './providers/anthropic.js';
import { openaiProvider } from './providers/openai.js';
import {
  providerSpecOf,
  readProviderConfig,
  readProviderKey,
  type ProviderConfig,
  type ProviderEntry,
} from './config.js';
import type { FetchLike } from './probe.js';

/**
 * provider 的 max_visibility 是从地址 + 声明的引擎身份推导的，设置页不提供放开的开关（plan §9.1）。
 *
 * 理由：这个上限不是偏好，是事实：api:* 会把内容发出这台机器。
 * 做成可配置项的结果是某天赶时间时把它调高，然后忘掉。
 *
 * **没有内置接入点。** 注册表里只有你在设置里配过的东西。
 *
 * 原来有过两个内置的，都去掉了，理由是同一个 —— 你不知道它在：
 *
 *   - `api:anthropic`，key 从环境变量 `ANTHROPIC_API_KEY` 读。shell 里恰好设过那个变量，
 *     这个应用就凭空多出一个云端出口，而设置页上你一个接入点都没配。
 *   - `local:ollama`，模型写死 `qwen2.5-coder:7b`（可被 `ASSIT_OLLAMA_MODEL` 覆盖）。
 *     它不出这台机器，可它让设置页列着一个你从没选过的模型、标着「没装」——
 *     像一个配好了却坏掉的东西。环境变量那个口子也一样看不见：双击打开的应用
 *     读不到你 shell 里的变量，同一份配置在终端和应用里是两个答案。
 *
 * 本机推理现在走 `local.ts`：探测这台机器上开着哪家，你挑一个模型，存进 providers.yaml。
 */

/**
 * 注入口，测试用：假的网络、假的 key 读取。
 * 测试里真去读密钥文件的话，读的是这台机器主人的那一份 —— 一个都不该碰
 */
export interface ProviderDeps {
  fetchImpl?: FetchLike;
  readKey?: (id: string) => string | null;
}

/** 用户在设置里配的接入点。key 每次现读密钥文件，不驻留在内存里的对象上。 */
export function buildUserProvider(e: ProviderEntry, deps: ProviderDeps = {}): Provider {
  const spec = providerSpecOf(e);
  const read = deps.readKey ?? readProviderKey;
  const keyLoader = (): string | null => read(e.id);
  return e.protocol === 'anthropic'
    ? anthropicProvider(spec, keyLoader)
    : openaiProvider(spec, keyLoader, deps.fetchImpl);
}

/** 你配过、开着的接入点。空配置就是空注册表 —— 不会替你凭空长出一个出口。 */
export function buildRegistry(
  cfg: ProviderConfig = readProviderConfig(),
  deps: ProviderDeps = {},
): Map<string, Provider> {
  const m = new Map<string, Provider>();
  for (const e of cfg.providers) {
    if (!e.enabled) continue;
    const p = buildUserProvider(e, deps);
    m.set(p.spec.id, p);
  }
  return m;
}

export interface Route {
  provider: string;
  fallback: string[];
}

/** 任务 → 降级链。**某个任务不在表里 = 没有任何接入点可走**，路由当场报 NoProviderAvailable */
export interface RouteTable {
  [task: string]: Route;
}

/** 这几个任务的载荷天然可能是私有代码或私人邮件，本机接入点优先。 */
const LOCAL_FIRST: Task[] = ['code_analysis', 'code_map', 'email_classify'];

/**
 * 从用户配置算出路由表。降级链里不满足 visibility 的会被路由层**跳过**，
 * 而不是「降级到一个弱一点的模型」——那是两回事。
 *
 * 组内保持用户在配置里的顺序 —— 那是他自己排的，别猜。
 * code_map 的载荷是结构摘要（路径、模块名、import 边），和 code_analysis 发脱敏源码
 * 不是一回事，但默认仍然本地优先；放宽是逐仓库的一次明确勾选，不是默认值。
 * transcript_extract 不进 LOCAL_FIRST：输入是人审过的脱敏稿（private），
 * 「接自己的 API key 就能用」正是这一步要的。
 * 知识库与练习那几个（kb_ingest / kb_query / kb_quiz / practice_digest / md_extract）同理：载荷默认
 * private（你上传的资料、你的自评和卡点），云端接入点排前面 —— 前提是它打开了「允许处理私有内容」，
 * 否则路由层跳过它；全跳过就是 PrivacyBlocked，不会降级成发出去。
 *
 * 没填模型名的跳过：它连「测试连接」都过不了，排进链里只会让第一跳固定失败。
 * 一个都没有时返回空表，而不是填一个不存在的默认 id —— 后者会让路由在一个
 * 谁都没配过的名字上「不可用」，报错也就指不到真正该做的那件事。
 */
export function routesWithConfig(cfg: ProviderConfig = readProviderConfig()): RouteTable {
  const specs = cfg.providers
    .filter((p) => p.enabled && p.model.trim())
    .map(providerSpecOf);
  const out: RouteTable = {};
  if (specs.length === 0) return out;

  const local = specs.filter((s) => s.kind === 'local').map((s) => s.id);
  const remote = specs.filter((s) => s.kind !== 'local').map((s) => s.id);
  for (const task of ALL_TASKS) {
    const chain = [...new Set(LOCAL_FIRST.includes(task) ? [...local, ...remote] : [...remote, ...local])];
    out[task] = { provider: chain[0]!, fallback: chain.slice(1) };
  }
  return out;
}

export function canHandle(spec: ProviderSpec, visibility: Visibility): boolean {
  return VIS_RANK[visibility] <= VIS_RANK[spec.max_visibility];
}
