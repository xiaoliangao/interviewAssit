import { normalizeBaseUrl, providerVisibility, visibilityForEndpoint, type ProviderEntry } from './config.js';
import { postChat } from './providers/openai.js';
import { isQuotaError } from './http-error.js';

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
  // 额度不够也常回 401 / 403（中转服务的 insufficient_user_quota）：别说成 key 不对，让人去改一个没问题的 key
  if (isQuotaError(status, body)) return '额度不足。请为这个模型服务充值后再试。';
  if (status === 401 || status === 403) return `Key 无效或没有权限（${status}）。${snip}`;
  if (status === 404) {
    return `地址或模型名不正确（404）。请检查地址是否多写或少写了 /v1，以及模型名「${entry.model}」是否正确。${snip}`;
  }
  if (status === 429) return `请求过于频繁（429），请稍后再试。${snip}`;
  if (status === 400) return `请求被拒绝（400），可能是模型名不正确：${snip}`;
  if (status >= 500) return `服务端出错（${status}），请稍后再试。${snip}`;
  return `HTTP ${status}：${snip}`;
}

function explainThrown(e: unknown, base: string): string {
  const m = (e as Error)?.message ?? String(e);
  if (/abort|timeout/i.test(m)) return `连接超时。请检查 ${base} 是否可以访问，以及是否需要代理。`;
  if (/ENOTFOUND|getaddrinfo/i.test(m)) return `无法解析域名，请检查地址（${base}）。`;
  if (/ECONNREFUSED/i.test(m)) {
    return `连接被拒绝。如果是本地服务（LM Studio / Ollama / vLLM），请确认已启动且端口正确。（${base}）`;
  }
  if (/certificate|SELF_SIGNED|TLS/i.test(m)) return `证书校验失败：${m}`;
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
    note: models.length === 0 ? '该服务未返回模型列表，请手动填写模型名。' : '',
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
    return { ok: false, latencyMs: 0, detail: '请填写模型名。' };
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
          ? '云端服务，可处理私有内容（简历、面试回答），保密内容不会发送。'
          : '云端服务，仅处理公开内容。')
        : spec.kind === 'local'
          ? `本机地址，服务类型为 ${entry.local_engine}，可处理私有和保密内容。服务类型由你指定，系统无法验证。`
          : `本机地址，但未指定服务类型，按云端处理（${spec.max === 'private' ? '最高处理私有内容' : '仅处理公开内容'}）。` +
            '该地址也可能是转发到云端的代理。请在设置中指定服务类型。';
    return {
      ok: true,
      latencyMs,
      model: entry.model,
      detail: `连接成功，${latencyMs} ms，模型返回「${text.replace(/\s+/g, '').slice(0, 12) || '（空）'}」。${note}`,
    };
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - started, detail: explainThrown(e, base) };
  }
}
