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
 * 只支持两种协议，因为几乎所有能用的服务都在这两种里：
 *   - `openai`    —— OpenAI / DeepSeek / Kimi / 通义 / 智谱 / vLLM / LM Studio / Ollama 的兼容口
 *   - `anthropic` —— Anthropic 官方口
 * 再加第三种协议的收益远小于维护成本。
 *
 * key 不在这个文件里，在系统钥匙串（account = `model:<id>`）。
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
  /**
   * 跑在这个回环地址上的，是哪个本机推理服务。
   *
   * **这是你的声明，不是系统证实的事实**，但没有它就够不上 `nda`。
   * 理由见 `providerVisibility()`：一个 `127.0.0.1:8080` 上的云中转
   * （LiteLLM / one-api / SSH 隧道）和一个真的 Ollama，从地址上完全分不开。
   *
   * 非回环地址填了也没用 —— 那种情况下字节确实离开了这台机器。
   */
  local_engine: z.enum(['ollama', 'lmstudio', 'vllm', 'llamacpp', 'other']).optional(),
  /**
   * 你明确允许这个云端接入点处理**私有**内容（本机代码、面试回答这类）。
   *
   * 默认 false。打开之后这个接入点的上限从 `public` 抬到 `private` ——
   * 抬不到 `nda`，那一档永远只走本机。区别在于：`private` 是你自己的东西，
   * 你有权决定它去哪；`nda` 是你对别人的承诺，不是你一个人能免除的。
   *
   * 按接入点声明而不是做一个全局开关：你可能信任自建的中转，
   * 但不想让某家公有云拿到同样的东西。一个「关掉隐私」的总开关
   * 只会被打开一次然后再没人想起来。
   */
  accepts_private: z.boolean().default(false),
  /**
   * 允许把**面试录音**发给这个接入点转写。默认 false。
   * 这和 accepts_private 是两个不同的决定：private 是你自己的东西；
   * 录音里有对方的声音，这是你替对方做的决定，工具证实不了对方同意过。
   * 所以单独一栏、单独勾，勾了之后每次转写还要再确认一遍。
   *
   * 只对 openai 协议有意义 —— Anthropic 协议没有转写接口。
   */
  accepts_recordings: z.boolean().default(false),
  /** 转写用的模型名，如 whisper-1 / gpt-4o-transcribe / whisper-large-v3。空 = 这个接入点不做转写 */
  audio_model: z.string().optional(),
});
export type ProviderEntry = z.infer<typeof ProviderEntry>;
export type LocalEngine = NonNullable<ProviderEntry['local_engine']>;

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
 * 光看地址，这个接入点**最多**可能到哪个敏感级。
 *
 * 只认字面量回环地址。刻意不做 DNS 解析、不认 LAN 段：
 *   - `http://192.168.1.9:11434` 是同事的机器，数据确实离开了你这台
 *   - 一个解析到 127.0.0.1 的域名今天是本机，改一条 DNS 记录就不是了
 * 判断标准必须是看一眼就能复核的，否则「它是本地的」会变成一句没人验证过的话。
 *
 * **注意这只是天花板，不是结论。** 回环地址是必要条件不是充分条件 ——
 * 结论要走 `providerVisibility()`。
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

/**
 * 这个接入点实际能处理到哪个敏感级。**地址 + 声明的引擎身份，缺一不可。**
 *
 * 为什么光有回环地址不够：`http://127.0.0.1:8080/v1` 上跑的可能是 Ollama，
 * 也可能是 LiteLLM / one-api / 一条 SSH 隧道 —— 后者把请求原样转给云端。
 * 两者从 URL 上一个字都不差。只按地址判的后果是：私有仓库代码、面试回答、
 * 录音转写（全是 nda）经中转发到云上，而界面上写着「保密」。
 * 这比没有隐私拦截更糟 —— 它给了一个假的安心。
 *
 * 所以要到 `nda`，用户必须另外说明「跑在这儿的是哪个本机推理服务」。
 * 这句声明系统证实不了（中转完全可以伪装成 Ollama 应答），但它把
 * 「你没想过这件事」和「你想过并且确认了」分开了 —— 前者是默认，后者要动手。
 * 这和录音导入那条是同一个形状：**记下的是你的声明，不是一份证明。**
 *
 * 没声明的回环地址按 `api:` 对待，不是 `local:` —— `local:` 这个前缀在
 * 路由里的含义就是「够得上 nda」，让它名不副实会让整条规则失去意义。
 */
export function providerVisibility(e: ProviderEntry): { kind: ProviderKind; max: Visibility } {
  const addr = visibilityForEndpoint(normalizeBaseUrl(e.base_url));
  const cloud: { kind: ProviderKind; max: Visibility } = {
    kind: 'api',
    // 你可以放行自己的私有内容，但放不了 nda —— 那是对别人的承诺
    max: e.accepts_private ? 'private' : 'public',
  };
  if (addr.kind !== 'local') return cloud;
  return e.local_engine ? addr : cloud;
}

/** 钥匙串账号名。带前缀是为了和邮箱账号（就是邮箱地址）分开。 */
export function keyAccount(id: string): string {
  return `model:${id}`;
}

export function providerSpecOf(e: ProviderEntry): ProviderSpec & { protocol: Protocol } {
  const base = normalizeBaseUrl(e.base_url);
  const { kind, max } = providerVisibility(e);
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
    // 坏配置不静默吞掉。上一次 rubric 的教训就是这个：
    // 一个读不出来的配置被当成「没有配置」，界面上一切正常，只是什么都不工作。
    throw new Error(
      `模型配置读不了：${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('；')}`,
    );
  }
  return parsed.data;
}

const HEADER = `# 模型接入点。key 不在这里 —— 在系统钥匙串。
#
# 能处理的最高敏感级由两件事决定，不是一个偏好：
#   - nda    只走本机：回环地址 + 声明了 local_engine。这一档没有开关
#   - private 云端接入点也能处理，但要你显式写 accepts_private: true
#   - public  默认
# 区别在于 private 是你自己的东西，nda 是你对别人的承诺。
#
# 面试录音另有一栏 accepts_recordings（配 audio_model）：录音里有面试官的声音，
# 那是你替对方做的决定，所以不跟 accepts_private 走，勾了之后每次转写还要再确认。
`;

export function saveProviderConfig(cfg: ProviderConfig, file = providersFile()): void {
  const next = ProviderConfig.parse(cfg);
  const dup = next.providers.map((p) => p.id).filter((id, i, a) => a.indexOf(id) !== i);
  if (dup.length) throw new Error(`接入点 id 重复：${[...new Set(dup)].join('、')}`);
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, HEADER + YAML.stringify(next, { lineWidth: 0 }), 'utf8');
}

/**
 * 存 key。存不进钥匙串就报错，不退化成写文件。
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

/** key 只用来显示「配没配」和尾四位，完整 key 永远不回渲染进程。 */
export function keyHint(key: string | null): string | null {
  if (!key) return null;
  return key.length <= 8 ? '••••' : `${key.slice(0, 3)}…${key.slice(-4)}`;
}
