/**
 * 模型服务回了一个非 2xx：翻成一句人话，并说清楚值不值得重试。
 *
 * 以前原样抛「api:oai 403: {"error":{"message":"user quota is not enough…」，网申助手侧栏就把这串 JSON 印成红字
 * （2026-10-05 用户截图）。额度不够、密钥不对是要人去处理的，重试多少次都一样；限流、5xx 才等一下再试。
 * 原文留在 `detail` 里，不上屏
 */

/**
 * 是不是「额度 / 余额不够」。各家写法不一：OpenAI 是 429 insufficient_quota，one-api / new-api 这类中转是
 * 403 insufficient_user_quota（用户那一家就是），也有回 402 的
 */
export function isQuotaError(status: number, body: string): boolean {
  return status === 402
    || /insufficient[_ ]?(user[_ ]?)?quota|quota[_ ]?(is )?not enough|exceeded your current quota|insufficient[_ ]?balance|余额不足|额度不足|欠费/i.test(body);
}

/** 服务端自己写的那句错误（JSON 里的 error.message），拿不到就是正文开头 */
function said(body: string): string {
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    const m = typeof j.error === 'string' ? j.error : j.error?.message ?? j.message;
    if (m) return m.replace(/\s+/g, ' ').slice(0, 120);
  } catch { /* 不是 JSON */ }
  return body.replace(/\s+/g, ' ').slice(0, 120);
}

export function describeHttpError(provider: string, status: number, body: string): string {
  if (isQuotaError(status, body)) return `无法调用模型：模型服务 ${provider} 额度不足。请为它充值，或在「设置」中换一个模型服务。`;
  if (status === 401) return `无法调用模型：模型服务 ${provider} 的密钥无效。请在「设置」中更新密钥。`;
  if (status === 403) return `无法调用模型：模型服务 ${provider} 拒绝了请求（403）。请检查它的密钥和权限。`;
  if (status === 404) return `无法调用模型：模型服务 ${provider} 找不到这个模型（404）。请在「设置」中检查地址和模型名称。`;
  if (status === 429) return `模型服务 ${provider} 请求过于频繁（429），请稍后再试。`;
  if (status >= 500) return `模型服务 ${provider} 暂时不可用（${status}），请稍后再试。`;
  const s = said(body);
  return `无法调用模型：模型服务 ${provider} 拒绝了请求（${status}）${s ? `：${s}` : '。'}`;
}

export class ProviderHttpError extends Error {
  /** 等一下再试有没有用：限流、超时、5xx 有；额度、密钥、请求本身不对的没有 */
  readonly retryable: boolean;
  constructor(readonly provider: string, readonly status: number, readonly detail: string) {
    super(describeHttpError(provider, status, detail));
    this.name = 'ProviderHttpError';
    this.retryable = !isQuotaError(status, detail) && (status === 408 || status === 429 || status >= 500);
  }
}
