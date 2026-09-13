import type { Provider, ProviderSpec } from '../types.js';

/**
 * Anthropic `/messages` 协议。
 *
 * key 从 `keyLoader` 来而不是写死读环境变量：内置的 `api:anthropic` 传的是
 * 读 env 的闭包，用户自己配的接入点传的是读钥匙串的闭包 —— 两条路走同一个实现。
 */
export function anthropicProvider(
  spec: ProviderSpec,
  keyLoader: () => string | null = () => process.env[spec.credential_ref ?? 'ANTHROPIC_API_KEY'] ?? null,
): Provider {
  const base = (spec.endpoint ?? 'https://api.anthropic.com/v1').replace(/\/+$/, '');
  return {
    spec,
    isAvailable: () => Boolean(keyLoader()),
    async complete(req) {
      const key = keyLoader();
      if (!key) throw new Error(`${spec.id} 还没有配 API key`);
      const res = await fetch(`${base}/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: req.model,
          max_tokens: req.maxTokens,
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          ...(req.system ? { system: req.system } : {}),
          messages: [{ role: 'user', content: req.prompt }],
        }),
      });
      if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const json = (await res.json()) as {
        content?: { type: string; text?: string }[];
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const text = (json.content ?? [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('');
      return {
        text,
        inputTokens: json.usage?.input_tokens,
        outputTokens: json.usage?.output_tokens,
      };
    },
  };
}
