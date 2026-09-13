import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import type { Visibility } from '@assit/contract';
import { ensureDir, paths } from '../util/paths.js';
import { getPassword, setPassword, deletePassword } from '../util/keychain.js';
import type { ProviderKind, ProviderSpec } from './types.js';

/**
 * 用户自己配的模型接入点（DESIGN §10.1）。
 *
 * 只支持两种协议，因为**几乎所有能用的服务都在这两种里**：
 *   - `openai`    —— OpenAI / DeepSeek / Kimi / 通义 / 智谱 / vLLM / LM Studio / Ollama 的兼容口
 *   - `anthropic` —— Anthropic 官方口
 * 再加第三种协议的收益远小于维护成本。
 *
 * **key 不在这个文件里**，在系统钥匙串（account = `model:<id>`）。
 * 这个 YAML 会被备份、被同步到云盘、在你发日志给别人排查时一起出去。
 */

export type Protocol = 'openai' | 'anthropic';

export const ProviderEntry = z.object({
  /** 稳定标识，用户可改显示名但这个不动 —— 钥匙串账号和路由都引用它 */
  id: z.string().min(1).regex(/^[a-z0-9][a-z0-9._-]*$/, 'id 只能用小写字母、数字、. _ -'),
  label: z.string().default(''),
  protocol: z.enum(['openai', 'anthropic']),
  base_url: z.string().min(1),
  model: z.string().default(''),
  enabled: z.boolean().default(true),
});
export type ProviderEntry = z.infer<typeof ProviderEntry>;

export const ProviderConfig = z.object({
  version: z.literal(1).default(1),
  providers: z.array(ProviderEntry).default([]),
});
export type ProviderConfig = z.infer<typeof ProviderConfig>;

export const EMPTY_CONFIG: ProviderConfig = { version: 1, providers: [] };

/**
 * base_url 归一化。
 *
 * 人会把这三种都粘进来，而且都认为自己是对的：
 *   `https://api.deepseek.com` / `https://api.deepseek.com/` / `https://api.deepseek.com/v1`
 * 拼接时不处理的结果是 `//v1/chat/completions` 或者 `/v1/v1/...`，
 * 报 404 之后没人猜得到是少了还是多了一个 v1。
 *
 * 规则：去掉尾斜杠；已经以 /v1（或别的版本段）结尾就原样用，否则补 /v1。
 * 少数服务挂在子路径上（`https://x.com/api/openai/v1`），所以判断的是
 * 「最后一段像不像版本号」，不是「整个 URL 等不等于某个已知域名」。
 */
export function normalizeBaseUrl(raw: string): string {
  const t = raw.trim().replace(/\/+$/, '');
  if (!t) return t;
  const last = t.split('/').pop() ?? '';
  return /^v\d+(beta|alpha)?$/i.test(last) ? t : `${t}/v1`;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '[::1]']);

/**
 * 这个接入点能处理到哪个敏感级 —— **从 URL 推导，不给开关**。
 *
 * 和 DEFAULT_PROVIDERS 里硬编码 max_visibility 是同一条规则的延伸：
 * 上限不是偏好，是事实。字节出没出这台机器，URL 已经回答了。
 *
 * 只认**字面量回环地址**。刻意不做 DNS 解析、不认 LAN 段：
 *   - `http://192.168.1.9:11434` 是同事的机器，数据确实离开了你这台
 *   - 一个解析到 127.0.0.1 的域名今天是本机，改一条 DNS 记录就不是了
 * 判断标准必须是看一眼就能复核的，否则「它是本地的」会变成一句没人验证过的话。
 */
export function visibilityForEndpoint(baseUrl: string): { kind: ProviderKind; max: Visibility } {
  let host = '';
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return { kind: 'api', max: 'public' };
  }
  return LOOPBACK.has(host) ? { kind: 'local', max: 'nda' } : { kind: 'api', max: 'public' };
}

/** 钥匙串账号名。带前缀是为了和邮箱账号（就是邮箱地址）分开。 */
export function keyAccount(id: string): string {
  return `model:${id}`;
}

export function providerSpecOf(e: ProviderEntry): ProviderSpec & { protocol: Protocol } {
  const base = normalizeBaseUrl(e.base_url);
  const { kind, max } = visibilityForEndpoint(base);
  return {
    id: `${kind === 'local' ? 'local' : 'api'}:${e.id}`,
    kind,
    max_visibility: max,
    model: e.model,
    endpoint: base,
    credential_ref: keyAccount(e.id),
    protocol: e.protocol,
  };
}

// ── 读写 ────────────────────────────────────────────────────────────────

export function providersFile(): string {
  return paths.providers;
}

export function readProviderConfig(file = providersFile()): ProviderConfig {
  if (!fs.existsSync(file)) return structuredClone(EMPTY_CONFIG);
  const raw = YAML.parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!raw) return structuredClone(EMPTY_CONFIG);
  const parsed = ProviderConfig.safeParse(raw);
  if (!parsed.success) {
    // 坏配置**不静默吞掉**。上一次 rubric 的教训就是这个：
    // 一个读不出来的配置被当成「没有配置」，界面上一切正常，只是什么都不工作。
    throw new Error(
      `模型配置读不了：${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('；')}`,
    );
  }
  return parsed.data;
}

const HEADER = `# 模型接入点。key 不在这里 —— 在系统钥匙串。
# 能处理的最高敏感级由 base_url 推导：只有回环地址（127.0.0.1 / localhost）
# 才算本机、才能处理 private / nda。这不是开关，改不了。
`;

export function saveProviderConfig(cfg: ProviderConfig, file = providersFile()): void {
  const next = ProviderConfig.parse(cfg);
  const dup = next.providers.map((p) => p.id).filter((id, i, a) => a.indexOf(id) !== i);
  if (dup.length) throw new Error(`接入点 id 重复：${[...new Set(dup)].join('、')}`);
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, HEADER + YAML.stringify(next, { lineWidth: 0 }), 'utf8');
}

/**
 * 存 key。**存不进钥匙串就报错，不退化成写文件。**
 * 空字符串等于「删掉这个 key」，不是「存一个空 key」。
 */
export function saveProviderKey(id: string, key: string): void {
  const k = key.trim();
  if (!k) {
    deletePassword(keyAccount(id));
    return;
  }
  setPassword(keyAccount(id), k);
}

export function readProviderKey(id: string): string | null {
  return getPassword(keyAccount(id));
}

export function forgetProvider(id: string): void {
  deletePassword(keyAccount(id));
}

/** key 只用来显示「配没配」和尾四位，**完整 key 永远不回渲染进程**。 */
export function keyHint(key: string | null): string | null {
  if (!key) return null;
  return key.length <= 8 ? '••••' : `${key.slice(0, 3)}…${key.slice(-4)}`;
}
