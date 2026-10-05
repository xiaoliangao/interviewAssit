import type { Provider, ProviderSpec } from '../types.js';
import { ProviderHttpError } from '../http-error.js';

/**
 * Anthropic `/messages` 协议。
 *
 * key 一律由 `keyLoader` 提供，调用方传的是读密钥文件的闭包。
 * 默认值返回 null 而不是去读环境变量：一个能从 env 里自己捡到 key 的
 * provider，会让这台机器上恰好设过 `ANTHROPIC_API_KEY` 的人凭空多出
 * 一个他从没在界面上配过的云端出口。
 */
export function anthropicProvider(
  spec: ProviderSpec,
  keyLoader: () => string | null = () => null,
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
      if (!res.ok) throw new ProviderHttpError(spec.id, res.status, (await res.text()).slice(0, 2000));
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
