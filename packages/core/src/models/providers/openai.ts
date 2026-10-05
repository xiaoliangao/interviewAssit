import type { Provider, ProviderSpec } from '../types.js';
import type { FetchLike } from '../probe.js';
import { ProviderHttpError } from '../http-error.js';

/**
 * 新一代 OpenAI 模型（推理模型）不认 `max_tokens`、要 `max_completion_tokens`，有的还只认默认 temperature ——
 * 400 里会点名是哪个参数（2026-10-04 用户的接入点就是这样，每个任务都失败）。而 DeepSeek、Ollama 这些兼容口
 * 只认 `max_tokens`。所以不按模型名猜：先照老写法发，被点名拒绝了再改那一处，按「地址 + 模型」记住
 */
const quirks = new Map<string, { completionTokens: boolean; noTemperature: boolean }>();

/** 推理模型的输出上限至少给这么多：它想的那一截也算在里面 */
const REASONING_FLOOR = 8000;

/** 400 的正文点名拒绝了哪个参数 */
function rejected(body: string): 'max_tokens' | 'temperature' | null {
  let param = '';
  let message = body;
  try {
    const j = JSON.parse(body) as { error?: { param?: string; message?: string } };
    param = j.error?.param ?? '';
    message = j.error?.message ?? body;
  } catch { /* 不是 JSON，按原文认 */ }
  if (param === 'max_tokens' || /max_completion_tokens/.test(message)) return 'max_tokens';
  if (param === 'temperature' || /\btemperature\b/.test(message) && /unsupported|not support/i.test(message)) return 'temperature';
  return null;
}

/** 测试用：清掉记住的那几条 */
export function resetOpenaiQuirks(): void {
  quirks.clear();
}

export interface ChatRequest {
  model: string;
  prompt: string;
  system?: string;
  maxTokens: number;
  temperature?: number;
}

export interface ChatReply {
  status: number;
  ok: boolean;
  /** 原样的响应正文（成功时是 JSON 文本，失败时是对方的错误说明） */
  body: string;
}

/**
 * 发一次 `/chat/completions`。被点名拒绝的参数改一处再发（最多两次），返回最后一次的响应。
 * 「测试连接」也走这里 —— 它以前自己拼请求，于是生成修好了、测试连接照样 400，还说「多半是模型名不对」
 */
export async function postChat(
  fetchImpl: FetchLike,
  base: string,
  key: string | null,
  req: ChatRequest,
  signal?: AbortSignal,
): Promise<ChatReply> {
  const memo = `${base}|${req.model}`;
  const quirk = { ...(quirks.get(memo) ?? { completionTokens: false, noTemperature: false }) };
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({
        model: req.model,
        // 推理模型的上限里含它自己想的那一截：照原样给 300，常常想完就没额度了、回一个空答案
        ...(quirk.completionTokens
          ? { max_completion_tokens: Math.max(req.maxTokens, REASONING_FLOOR) }
          : { max_tokens: req.maxTokens }),
        ...(req.temperature !== undefined && !quirk.noTemperature ? { temperature: req.temperature } : {}),
        messages: [
          ...(req.system ? [{ role: 'system', content: req.system }] : []),
          { role: 'user', content: req.prompt },
        ],
      }),
      ...(signal ? { signal } : {}),
    });
    const body = await res.text();
    if (!res.ok && res.status === 400 && attempt < 2) {
      const fix = rejected(body);
      if (fix === 'max_tokens' && !quirk.completionTokens) { quirk.completionTokens = true; quirks.set(memo, { ...quirk }); continue; }
      if (fix === 'temperature' && req.temperature !== undefined && !quirk.noTemperature) { quirk.noTemperature = true; quirks.set(memo, { ...quirk }); continue; }
    }
    return { status: res.status, ok: res.ok, body };
  }
}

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
      const r = await postChat(fetchImpl, base, keyLoader(), req);
      if (!r.ok) throw new ProviderHttpError(spec.id, r.status, r.body.slice(0, 2000));
      const json = JSON.parse(r.body) as {
        choices?: { message?: { content?: string }; finish_reason?: string }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const choice = json.choices?.[0];
      const content = choice?.message?.content ?? '';
      // 一个字都没出来、因为长度停下：说清楚，别让上层拿一个空字符串去解析，报成「模型给的动作不合规矩」
      if (!content.trim() && choice?.finish_reason === 'length') {
        throw new Error(`${spec.id}：回答被长度上限截断，一个字都没出来（多半是推理模型想得太久）`);
      }
      return {
        text: content,
        inputTokens: json.usage?.prompt_tokens,
        outputTokens: json.usage?.completion_tokens,
      };
    },
  };
}
