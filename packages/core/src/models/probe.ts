import { normalizeBaseUrl, providerVisibility, visibilityForEndpoint, type ProviderEntry } from './config.js';
import { postChat } from './providers/openai.js';

/**
 * 「测试连接」和「探测模型列表」。
 *
 * 分成两件事是有原因的：`GET /models` 通过不代表能生成 —— 有些中转网关
 * 的模型列表是写死的静态 JSON，key 错了照样返回 200。所以测试连接必须
 * 真的发一次生成请求，否则你会在一个「✓ 连接正常」的界面上，
 * 等到第一次改简历时才发现 key 是错的。
 */

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ConnectionTest {
  ok: boolean;
  latencyMs: number;
  /** 给人看的结论。失败时说的是「去改哪里」，不是 HTTP 状态码 */
  detail: string;
  /** 真的跑通生成的那个模型名 */
  model?: string;
}

/** 把 HTTP / 网络故障翻译成「该去改哪一栏」。状态码本身没人想看。 */
function explain(status: number, body: string, entry: ProviderEntry): string {
  const snip = body.replace(/\s+/g, ' ').slice(0, 160);
  if (status === 401 || status === 403) return `API key 不对或没有权限（${status}）。${snip}`;
  if (status === 404) {
    return `地址或模型名不对（404）。检查 base_url 是不是少写/多写了 /v1，以及「${entry.model}」这个模型名在这家是不是这么写。${snip}`;
  }
  if (status === 429) return `被限流了（429），不是配置问题，过一会儿再试。${snip}`;
  if (status === 400) return `请求被拒（400），多半是模型名不对：${snip}`;
  if (status >= 500) return `对方服务出错（${status}），不是你这边的配置问题。${snip}`;
  return `HTTP ${status}：${snip}`;
}

function explainThrown(e: unknown, base: string): string {
  const m = (e as Error)?.message ?? String(e);
  if (/abort|timeout/i.test(m)) return `连不上（超时）。检查 ${base} 能不能访问，以及是否需要代理。`;
  if (/ENOTFOUND|getaddrinfo/i.test(m)) return `域名解析不了。base_url 的域名写错了？（${base}）`;
  if (/ECONNREFUSED/i.test(m)) {
    return `连接被拒。如果这是本机服务（LM Studio / Ollama / vLLM），先确认它开着、端口对得上。（${base}）`;
  }
  if (/certificate|SELF_SIGNED|TLS/i.test(m)) return `TLS 证书校验失败：${m}`;
  return m;
}

/**
 * 探测模型列表。
 *
 * 探不到不是错误 —— 不少中转和自建服务压根不实现 `/models`。
 * 所以返回空数组 + 一句解释，让界面退回到「手填模型名」，
 * 而不是把整个配置流程堵死在一个可选接口上。
 */
export async function listModels(
  entry: ProviderEntry,
  key: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<{ models: string[]; note: string }> {
  const base = normalizeBaseUrl(entry.base_url);
  const headers: Record<string, string> =
    entry.protocol === 'anthropic'
      ? { 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' }
      : key
        ? { authorization: `Bearer ${key}` }
        : {};
  let res: Response;
  try {
    res = await fetchImpl(`${base}/models`, { headers, signal: AbortSignal.timeout(12_000) });
  } catch (e) {
    return { models: [], note: explainThrown(e, base) };
  }
  if (!res.ok) {
    return { models: [], note: explain(res.status, await res.text(), entry) };
  }
  const json = (await res.json()) as { data?: { id?: string }[]; models?: { name?: string }[] };
  // OpenAI 与 Anthropic 都是 {data:[{id}]}；Ollama 原生口是 {models:[{name}]}，
  // 顺手认一下 —— 有人会把 11434 直接填进来而不是 /v1 兼容口。
  const models = [
    ...(json.data ?? []).map((m) => m.id ?? ''),
    ...(json.models ?? []).map((m) => m.name ?? ''),
  ]
    .filter(Boolean)
    .sort();
  return {
    models,
    note: models.length === 0 ? '这家没有返回模型列表，手填模型名就行 —— 这不影响使用。' : '',
  };
}

/** 真发一次最小生成请求。这才叫「测试连接」。 */
export async function probeProvider(
  entry: ProviderEntry,
  key: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<ConnectionTest> {
  const base = normalizeBaseUrl(entry.base_url);
  const started = Date.now();
  if (!entry.model.trim()) {
    return { ok: false, latencyMs: 0, detail: '还没填模型名。点「探测模型」挑一个，或者手填。' };
  }
  const isAnthropic = entry.protocol === 'anthropic';
  try {
    let status: number;
    let raw: string;
    if (isAnthropic) {
      const res = await fetchImpl(`${base}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: entry.model, max_tokens: 16, messages: [{ role: 'user', content: '回一个字：好' }] }),
        signal: AbortSignal.timeout(30_000),
      });
      status = res.status;
      raw = await res.text();
    } else {
      // 和真生成走同一条路：参数被点名拒绝时怎么改、改过的记住，两边一致 —— 测试连接通了，生成就该通
      const r = await postChat(fetchImpl, base, key, { model: entry.model, maxTokens: 16, prompt: '回一个字：好' }, AbortSignal.timeout(60_000));
      status = r.status;
      raw = r.body;
    }
    const latencyMs = Date.now() - started;
    if (status < 200 || status >= 300) {
      return { ok: false, latencyMs, detail: explain(status, raw, entry) };
    }
    const json = JSON.parse(raw) as {
      choices?: { message?: { content?: string } }[];
      content?: { type: string; text?: string }[];
    };
    const text = isAnthropic
      ? (json.content ?? []).map((b) => b.text ?? '').join('')
      : (json.choices?.[0]?.message?.content ?? '');
    // 「通了」和「它是本机的」是两件事。测试连接只能证明前者 ——
    // 早先这里对着一个回环地址就直说「算本机，可以处理 NDA 内容」，
    // 而那个地址上完全可能是一条转发到云端的中转
    const addr = visibilityForEndpoint(base);
    const spec = providerVisibility(entry);
    const note =
      addr.kind !== 'local'
        ? (spec.max === 'private'
          ? '这是云端接入点，你允许了它处理私有内容（简历、面试回答）；标了保密的永远到不了它。'
          : '这是云端接入点，只会拿到 public 级内容。')
        : spec.kind === 'local'
          ? `回环地址，且你声明了跑的是 ${entry.local_engine} —— 按本机算，可以处理私有代码和 NDA 内容。这条声明系统证实不了。`
          : `回环地址，但没说明跑的是哪个本机推理服务，所以仍然按云端对待（最多到 ${spec.max}，到不了 NDA）—— ` +
            '这个地址上也可能是一条转发到云端的中转。去设置里补上引擎身份。';
    return {
      ok: true,
      latencyMs,
      model: entry.model,
      detail: `通了，${latencyMs}ms，模型回了「${text.replace(/\s+/g, '').slice(0, 12) || '（空）'}」。${note}`,
    };
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - started, detail: explainThrown(e, base) };
  }
}
