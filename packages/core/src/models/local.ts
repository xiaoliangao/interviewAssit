import {
  normalizeBaseUrl,
  providerVisibility,
  readProviderConfig,
  saveProviderConfig,
  visibilityForEndpoint,
  type ProviderConfig,
  type ProviderEntry,
} from './config.js';
import type { FetchLike } from './probe.js';

/**
 * 本机推理服务：探测 + 让人挑一个模型。
 *
 * 这里原来是一个内置接入点 `local:ollama`，模型写死 `qwen2.5-coder:7b`。
 * 机器上什么都没装时，设置页照样列着它 ——「local:ollama　qwen2.5-coder:7b　没装」——
 * 看起来像一个已经配好、只是坏了的接入点，还点名了一个用户从没选过的模型，
 * 于是人会去怀疑自己是不是装过什么。它其实只是一个空槽位。
 *
 * 所以现在没有内置接入点了：本机推理和云端接入点一样，**只有你选过才存在**。
 * 这一层只做两件事 —— 看看这台机器上开着哪家、各有哪些模型；把你挑中的那个
 * 写进 providers.yaml（带上 `local_engine`，否则回环地址也只按 public 算）。
 * 探测从不写配置：探到了 Ollama 也不替你挑模型，挑哪个是你的决定。
 *
 * 只认两家的默认端口。改过端口的、vLLM / llama.cpp 这类，走「加一个接入点」
 * 手填回环地址并声明引擎 —— 那条路一直都在，这里不再猜一遍。
 */

export type DetectableEngine = 'ollama' | 'lmstudio';

interface EngineInfo {
  engine: DetectableEngine;
  label: string;
  /**
   * 存进接入点配置的地址。两家都说 OpenAI 协议，所以本机和云端走同一个 provider ——
   * 原来 Ollama 单独有一个走原生 `/api/chat` 的实现，两条代码路径各有各的毛病
   */
  baseUrl: string;
  /** 列模型用的地址。Ollama 用原生的 `/api/tags`：比 `/v1/models` 早，老版本也有 */
  listUrl: string;
  /** 官网。界面上给一个按钮，不给安装命令 */
  site: string;
}

export const LOCAL_ENGINES: readonly EngineInfo[] = [
  {
    engine: 'ollama',
    label: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    listUrl: 'http://127.0.0.1:11434/api/tags',
    site: 'https://ollama.com/download',
  },
  {
    engine: 'lmstudio',
    label: 'LM Studio',
    baseUrl: 'http://127.0.0.1:1234/v1',
    listUrl: 'http://127.0.0.1:1234/v1/models',
    site: 'https://lmstudio.ai',
  },
];

export function engineInfo(engine: string): EngineInfo {
  const info = LOCAL_ENGINES.find((e) => e.engine === engine);
  if (!info) throw new Error(`不支持的本地模型服务：${engine}（仅支持 Ollama 和 LM Studio）`);
  return info;
}

export interface LocalEngineProbe {
  engine: DetectableEngine;
  /** 端口上有服务，**而且**按这一家的样子回了模型列表 */
  running: boolean;
  /** 能拿来对话的模型，按服务给的顺序（Ollama 是最近用过的在前） */
  models: string[];
}

/**
 * 嵌入模型（nomic-embed-text 这类）也会出现在列表里，但它不会对话 ——
 * 挑了它，第一次生成就失败，而失败的样子像「本机推理坏了」。按名字筛掉。
 */
const EMBEDDING = /embed/i;

async function probeEngine(info: EngineInfo, fetchImpl: FetchLike): Promise<LocalEngineProbe> {
  const none: LocalEngineProbe = { engine: info.engine, running: false, models: [] };
  let json: unknown;
  try {
    const res = await fetchImpl(info.listUrl, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return none;
    json = await res.json();
  } catch {
    // 连接被拒、超时、回的不是 JSON —— 对这一页来说都是「没检测到」
    return none;
  }
  // 只认这一家自己的形状。端口上随便一个什么服务回了 200，不等于那是 Ollama
  const names =
    info.engine === 'ollama'
      ? (json as { models?: { name?: unknown }[] })?.models?.map((m) => m?.name)
      : (json as { data?: { id?: unknown }[] })?.data?.map((m) => m?.id);
  if (!Array.isArray(names)) return none;
  const models = [
    ...new Set(names.filter((n): n is string => typeof n === 'string' && n.trim() !== '' && !EMBEDDING.test(n))),
  ];
  return { engine: info.engine, running: true, models };
}

/** 两家一起探。只碰 127.0.0.1 —— 探测本身不让任何字节离开这台机器 */
export async function detectLocalEngines(fetchImpl: FetchLike = fetch): Promise<LocalEngineProbe[]> {
  return Promise.all(LOCAL_ENGINES.map((info) => probeEngine(info, fetchImpl)));
}

/**
 * 这个接入点是不是指着那一家的默认端口。
 *
 * 按地址认，不按 id —— 你可能早就手动加过一个叫 `my-ollama` 的。
 * 主机只认字面量回环（和 `visibilityForEndpoint` 同一个口径），端口要对上。
 */
function pointsAt(e: ProviderEntry, info: EngineInfo): boolean {
  if (e.protocol !== 'openai') return false;
  const base = normalizeBaseUrl(e.base_url);
  if (visibilityForEndpoint(base).kind !== 'local') return false;
  try {
    return new URL(base).port === new URL(info.baseUrl).port;
  } catch {
    return false;
  }
}

export interface LocalChoice {
  /** providers.yaml 里那一条的 id */
  id: string;
  model: string;
  enabled: boolean;
  /** 选的模型在探到的列表里已经没有了（被删了）。这一家没开时无从判断，记 false */
  missing: boolean;
}

export interface LocalEngineView {
  engine: DetectableEngine;
  label: string;
  running: boolean;
  models: string[];
  site: string;
  /** 你在这一家选过的模型。null = 还没选 —— 路由里也就没有它，不会替你挑一个 */
  chosen: LocalChoice | null;
}

export interface LocalInferenceView {
  engines: LocalEngineView[];
  /** 你手动加的别的本机推理服务（vLLM / llama.cpp / 改过端口的 Ollama）的名字 */
  others: string[];
  /** 路由里有没有一个够得上保密级的本机接入点（选了模型、开着开关）。不代表它此刻在运行 */
  configured: boolean;
}

/**
 * 设置页「本机推理」那一栏要的全部东西。
 *
 * `chosen` 只认**声明了这家引擎**的条目：一个指着 11434、却没说明上面跑的是什么的接入点，
 * 路由按 public 对待它，在这里说「你选了 Ollama」就是在撒谎。
 */
export async function localInferenceStatus(
  cfg: ProviderConfig,
  fetchImpl: FetchLike = fetch,
): Promise<LocalInferenceView> {
  const probes = await detectLocalEngines(fetchImpl);
  const matched = new Set<string>();
  const engines = LOCAL_ENGINES.map((info, i): LocalEngineView => {
    const probe = probes[i]!;
    const e = cfg.providers.find((p) => pointsAt(p, info) && p.local_engine === info.engine && p.model.trim());
    if (e) matched.add(e.id);
    return {
      engine: info.engine,
      label: info.label,
      running: probe.running,
      models: probe.models,
      site: info.site,
      chosen: e
        ? { id: e.id, model: e.model, enabled: e.enabled, missing: probe.running && !probe.models.includes(e.model) }
        : null,
    };
  });
  const local = cfg.providers.filter((p) => providerVisibility(p).kind === 'local');
  return {
    engines,
    others: local.filter((p) => !matched.has(p.id)).map((p) => p.label || p.id),
    configured: local.some((p) => p.enabled && p.model.trim() !== ''),
  };
}

/**
 * 把「用这一家的这个模型」写进配置。纯函数，返回新配置。
 *
 * 已经有指着这个端口的条目就改它（换模型、补上引擎声明、打开），没有才新建 ——
 * 同一个服务配两条，路由会把它排两遍，设置页也会列两遍。
 *
 * `local_engine` 在这里写上，是因为人刚在「Ollama」那一行亲手点了选择：
 * 这就是那句声明。系统仍然证实不了这个端口后面不是一条中转（见 `providerVisibility`）。
 */
export function chooseLocalModel(
  cfg: ProviderConfig,
  engine: DetectableEngine,
  model: string,
): { cfg: ProviderConfig; id: string } {
  const info = engineInfo(engine);
  const name = model.trim();
  if (!name) throw new Error('先选一个模型');
  const providers = cfg.providers.map((p) => ({ ...p }));
  const i = providers.findIndex((p) => pointsAt(p, info));
  if (i >= 0) {
    const cur = providers[i]!;
    providers[i] = { ...cur, label: cur.label || info.label, model: name, local_engine: engine, enabled: true };
    return { cfg: { ...cfg, providers }, id: cur.id };
  }
  const taken = new Set(providers.map((p) => p.id));
  let id: string = engine;
  for (let n = 2; taken.has(id); n++) id = `${engine}-${n}`;
  providers.push({
    id,
    label: info.label,
    protocol: 'openai',
    base_url: info.baseUrl,
    model: name,
    enabled: true,
    local_engine: engine,
    accepts_private: false,
    accepts_recordings: false,
  });
  return { cfg: { ...cfg, providers }, id };
}

/**
 * 设置页「用这个」那一下。先现探一次：只收这一家此刻真有的模型。
 *
 * 不信任调用方传来的名字 —— 界面上的列表可能是几分钟前的，模型可能已经被删了。
 * 存一个不存在的模型名，下一次改简历时才以「本机推理出错」的样子冒出来。
 */
export async function useLocalModel(
  engine: DetectableEngine,
  model: string,
  opts: { fetchImpl?: FetchLike; file?: string } = {},
): Promise<{ id: string; model: string }> {
  const info = engineInfo(engine);
  const name = model.trim();
  if (!name) throw new Error('先选一个模型');
  const probe = (await detectLocalEngines(opts.fetchImpl ?? fetch)).find((p) => p.engine === engine)!;
  if (!probe.running) throw new Error(`${info.label} 现在没开。先把它打开，再回来选。`);
  if (!probe.models.includes(name)) {
    throw new Error(`${info.label} 里没有「${name}」这个模型了。点「再找一次」刷新列表。`);
  }
  const cfg = readProviderConfig(opts.file);
  const next = chooseLocalModel(cfg, engine, name);
  saveProviderConfig(next.cfg, opts.file);
  return { id: next.id, model: name };
}
