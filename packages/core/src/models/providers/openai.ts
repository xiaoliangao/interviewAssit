import type { Provider, ProviderSpec } from '../types.js';
import type { FetchLike } from '../probe.js';

/**
 * OpenAI `/chat/completions` 协议。
 *
 * 覆盖面比名字大得多：DeepSeek、Kimi、通义、智谱、硅基流动、
 * 以及本机跑的 vLLM / LM Studio / Ollama 兼容口全都说这套。
 * 所以「支持 openai 协议」实际上等于「支持绝大多数能用的服务」。
 *
 * endpoint 由 normalizeBaseUrl() 保证已经带上版本段，这里只拼最后一段路径。
 */
export function openaiProvider(
  spec: ProviderSpec,
  keyLoader: () => string | null,
  fetchImpl: FetchLike = fetch,
): Provider {
  const base = spec.endpoint ?? 'https://api.openai.com/v1';
  return {
    spec,
    async isAvailable() {
      // 云端没有 key 就是没配好。本机接入点没有 key 也能用（LM Studio / Ollama 默认不校验），
      // 但它可能没开 —— 以前这里对本机一律回 true，于是 Ollama 没开时路由照样选中它，
      // 报出来的是一句「fetch failed」，而不是「本机推理连不上，把它打开」。
      // 只问「端口上有没有东西应答」，回什么状态码都算开着：有的服务不实现 /models
      if (spec.kind !== 'local') return Boolean(keyLoader());
      try {
        await fetchImpl(`${base}/models`, { signal: AbortSignal.timeout(1500) });
        return true;
      } catch {
        return false;
      }
    },
    async complete(req) {
      const key = keyLoader();
      const res = await fetchImpl(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({
          model: req.model,
          max_tokens: req.maxTokens,
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          messages: [
            ...(req.system ? [{ role: 'system', content: req.system }] : []),
            { role: 'user', content: req.prompt },
          ],
        }),
      });
      if (!res.ok) throw new Error(`${spec.id} ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const json = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      return {
        text: json.choices?.[0]?.message?.content ?? '',
        inputTokens: json.usage?.prompt_tokens,
        outputTokens: json.usage?.completion_tokens,
      };
    },
  };
}
