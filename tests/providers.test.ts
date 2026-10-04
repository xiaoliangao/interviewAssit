import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_CONFIG,
  buildRegistry,
  keyHint,
  listModels,
  normalizeBaseUrl,
  openaiProvider,
  probeProvider,
  resetOpenaiQuirks,
  providerSpecOf,
  readProviderConfig,
  routesWithConfig,
  saveProviderConfig,
  visibilityForEndpoint,
  type ProviderConfig,
  type ProviderEntry,
} from '@assit/core';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-prov-'));
  process.env.ASSIT_DATA_DIR = dir;
});
afterEach(() => {
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const entry = (over: Partial<ProviderEntry> = {}): ProviderEntry => ({
  id: 'deepseek',
  label: '深度求索',
  protocol: 'openai',
  base_url: 'https://api.deepseek.com',
  accepts_private: false,
  accepts_recordings: false,
  model: 'deepseek-chat',
  enabled: true,
  ...over,
});

function res(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
}

describe('base_url 归一化', () => {
  it('三种写法归到同一个地址', () => {
    for (const raw of ['https://api.deepseek.com', 'https://api.deepseek.com/', 'https://api.deepseek.com/v1']) {
      expect(normalizeBaseUrl(raw)).toBe('https://api.deepseek.com/v1');
    }
  });

  it('挂在子路径上的服务不被砍掉路径', () => {
    expect(normalizeBaseUrl('https://gw.corp.com/api/openai/v1')).toBe('https://gw.corp.com/api/openai/v1');
    expect(normalizeBaseUrl('https://gw.corp.com/api/openai')).toBe('https://gw.corp.com/api/openai/v1');
  });

  it('已有的版本段不会被再补一层', () => {
    expect(normalizeBaseUrl('http://127.0.0.1:1234/v2')).toBe('http://127.0.0.1:1234/v2');
  });
});

describe('敏感级从 URL 推导', () => {
  it('回环地址算本机，能处理 nda', () => {
    for (const u of ['http://127.0.0.1:11434/v1', 'http://localhost:1234/v1', 'http://[::1]:8000/v1']) {
      expect(visibilityForEndpoint(u)).toEqual({ kind: 'local', max: 'nda' });
    }
  });

  it('局域网地址不算本机 —— 数据确实离开了这台机器', () => {
    expect(visibilityForEndpoint('http://192.168.1.9:11434/v1').max).toBe('public');
    expect(visibilityForEndpoint('http://10.0.0.5:8000/v1').max).toBe('public');
  });

  it('云端一律 public', () => {
    expect(visibilityForEndpoint('https://api.deepseek.com/v1')).toEqual({ kind: 'api', max: 'public' });
  });

  it('URL 写坏了按最保守的算，而不是抛异常', () => {
    expect(visibilityForEndpoint('不是个地址').max).toBe('public');
  });

  it('visibilityForEndpoint 给的是天花板，不是结论', () => {
    // 这个函数只回答「地址允不允许」。够不够得上要看 providerVisibility
    expect(visibilityForEndpoint('http://127.0.0.1:1234/v1')).toEqual({ kind: 'local', max: 'nda' });
  });
});

/**
 * 回环地址是必要条件，不是充分条件。
 *
 * `http://127.0.0.1:8080/v1` 上跑的可能是 Ollama，也可能是 LiteLLM / one-api /
 * 一条 SSH 隧道 —— 后者把请求原样转给云端，而两者从 URL 上一个字都不差。
 * 只按地址判的后果是：私有仓库代码、面试回答、录音转写（全是 nda）经中转
 * 发到云上，界面上却写着「保密」。**比没有拦截更糟，它给了假的安心。**
 */
describe('本机身份：地址够了还不算，得说明跑的是什么', () => {
  const loop = { base_url: 'http://127.0.0.1:8080' };

  it('回环但没声明引擎 → 按 api/public 对待，不是 local', () => {
    const spec = providerSpecOf(entry(loop));
    expect(spec.kind).toBe('api');
    expect(spec.max_visibility).toBe('public');
    expect(spec.id).toBe('api:deepseek');
  });

  it('回环 + 声明了引擎 → 才够 local/nda', () => {
    const spec = providerSpecOf(entry({ ...loop, local_engine: 'ollama' }));
    expect(spec.kind).toBe('local');
    expect(spec.max_visibility).toBe('nda');
    expect(spec.id).toBe('local:deepseek');
  });

  it('云中转和真本地，声明前分不开、声明后分得开', () => {
    const proxy = providerSpecOf(entry({ base_url: 'http://127.0.0.1:8080' }));
    const ollama = providerSpecOf(entry({ base_url: 'http://127.0.0.1:11434', local_engine: 'ollama' }));
    expect(proxy.max_visibility).toBe('public');
    expect(ollama.max_visibility).toBe('nda');
  });

  it('非回环地址声明了引擎也没用 —— 字节确实离开了这台机器', () => {
    const spec = providerSpecOf(entry({ base_url: 'https://api.deepseek.com', local_engine: 'ollama' }));
    expect(spec.kind).toBe('api');
    expect(spec.max_visibility).toBe('public');
  });

  it('声明 accepts_private 之后，云端接入点能到 private —— 但到不了 nda', () => {
    // private 是你自己的东西，你有权决定它去哪；
    // nda 是你对别人的承诺，不是你一个人能免除的
    const spec = providerSpecOf(entry({ accepts_private: true }));
    expect(spec.kind).toBe('api');
    expect(spec.max_visibility).toBe('private');
  });

  it('不声明时还是 public —— 默认不放行', () => {
    expect(providerSpecOf(entry()).max_visibility).toBe('public');
  });

  it('accepts_private 不影响本机接入点 —— 它本来就更高', () => {
    const spec = providerSpecOf(entry({
      base_url: 'http://127.0.0.1:11434', local_engine: 'ollama', accepts_private: true,
    }));
    expect(spec.kind).toBe('local');
    expect(spec.max_visibility).toBe('nda');
  });

  it('回环但没声明引擎 + accepts_private：按云端算，到 private 为止', () => {
    // 这正是「127.0.0.1 上的云中转」那个场景 —— 它可能真在转发，
    // 所以拿不到 nda；但你既然声明了接受 private，就给到 private
    const spec = providerSpecOf(entry({ base_url: 'http://127.0.0.1:8080', accepts_private: true }));
    expect(spec.kind).toBe('api');
    expect(spec.max_visibility).toBe('private');
  });

  it('局域网上的 Ollama 也不行 —— 那是同事的机器', () => {
    const spec = providerSpecOf(entry({ base_url: 'http://192.168.1.9:11434', local_engine: 'ollama' }));
    expect(spec.max_visibility).toBe('public');
  });
});

describe('配置文件', () => {
  it('没有文件时是空配置，不是报错', () => {
    expect(readProviderConfig()).toEqual(EMPTY_CONFIG);
  });

  it('存了能读回来，且 key 不在文件里', () => {
    saveProviderConfig({ version: 1, providers: [entry()] });
    const back = readProviderConfig();
    expect(back.providers[0]!.id).toBe('deepseek');
    const raw = fs.readFileSync(path.join(dir, 'config', 'providers.yaml'), 'utf8');
    expect(raw).not.toMatch(/api[_-]?key|sk-/i);
  });

  it('id 重复时拒绝保存 —— 两个同名接入点共用一个钥匙串账号', () => {
    expect(() => saveProviderConfig({ version: 1, providers: [entry(), entry()] })).toThrow(/重复/);
  });

  it('坏配置抛错，不装作「没有配置」', () => {
    const f = path.join(dir, 'config', 'providers.yaml');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, 'providers:\n  - id: x\n    protocol: 谷歌\n');
    expect(() => readProviderConfig()).toThrow(/模型配置读不了/);
  });

  it('录音那一栏默认关着，转写模型可以不填', () => {
    const f = path.join(dir, 'config', 'providers.yaml');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, 'providers:\n  - id: ds\n    protocol: openai\n    base_url: https://api.deepseek.com\n');
    const e = readProviderConfig().providers[0]!;
    expect(e.accepts_recordings).toBe(false);
    expect(e.audio_model).toBeUndefined();
    // 录音和私有内容是两个决定：开了其中一个不牵动另一个
    expect(e.accepts_private).toBe(false);
  });

  it('09-30 之前的配置文件（没有录音两栏）照样读得回，存回去也不丢别的键', () => {
    const f = path.join(dir, 'config', 'providers.yaml');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(
      f,
      'version: 1\nproviders:\n  - id: ds\n    label: 深度求索\n    protocol: openai\n' +
        '    base_url: https://api.deepseek.com\n    model: deepseek-chat\n    accepts_private: true\n',
    );
    const cfg = readProviderConfig();
    expect(cfg.providers[0]).toMatchObject({ id: 'ds', accepts_private: true, accepts_recordings: false });

    cfg.providers[0] = { ...cfg.providers[0]!, accepts_recordings: true, audio_model: 'whisper-1' };
    saveProviderConfig(cfg);
    expect(readProviderConfig().providers[0]).toMatchObject({
      accepts_private: true, accepts_recordings: true, audio_model: 'whisper-1', model: 'deepseek-chat',
    });
  });

  it('允许处理录音不抬敏感级：它不是 accepts_private 的另一个名字', () => {
    expect(providerSpecOf(entry({ accepts_recordings: true, audio_model: 'whisper-1' })).max_visibility).toBe('public');
  });

  it('key 只回提示，不回原文', () => {
    expect(keyHint('sk-abcdefghijklmnop')).toBe('sk-…mnop');
    expect(keyHint(null)).toBeNull();
  });
});

describe('路由插入', () => {
  const cfg = (providers: ProviderEntry[]): ProviderConfig => ({ version: 1, providers });

  it('没配任何接入点时路由表是空的 —— 不填一个谁都没配过的默认 id', () => {
    expect(routesWithConfig(cfg([]))).toEqual({});
  });

  it('配了就真的用得上 —— 每个任务都走它', () => {
    const r = routesWithConfig(cfg([entry()]));
    expect(r.resume_rewrite?.provider).toBe('api:deepseek');
    // 降级链里不再有一个内置的本机接入点垫底：那个写死 qwen 的 local:ollama 已经去掉了
    expect(r.resume_rewrite?.fallback).toEqual([]);
  });

  it('代码解析和邮件分类让本机接入点优先', () => {
    const r = routesWithConfig(
      // local_engine 是必须的 —— 没有它，回环地址也只按 api/public 算，
      // 这一条本来要测的是路由优先级，不是可见级规则本身
      cfg([entry(), entry({ id: 'lmstudio', base_url: 'http://127.0.0.1:1234', model: 'qwen', local_engine: 'lmstudio' })]),
    );
    expect(r.code_analysis?.provider).toBe('local:lmstudio');
    expect(r.resume_rewrite?.provider).toBe('api:deepseek');
  });

  it('没填模型名的不进链 —— 第一跳固定失败比没有更糟', () => {
    const r = routesWithConfig(cfg([entry({ model: '' })]));
    expect(r.resume_rewrite).toBeUndefined();
  });

  it('停用的不进链', () => {
    const r = routesWithConfig(cfg([entry({ enabled: false })]));
    expect(r.resume_rewrite).toBeUndefined();
  });

  it('没有内置接入点：空配置就是空注册表，环境变量也长不出一个出口', () => {
    // 从 env 捡 key 的 provider 会让恰好设过 ANTHROPIC_API_KEY 的人
    // 凭空多出一个他从没在界面上配过的云端出口；
    // 从 env 捡模型名的本机槽位会让设置页列着一个他从没选过的模型
    const saved = { ...process.env };
    process.env.ANTHROPIC_API_KEY = 'sk-ant-should-not-be-used';
    process.env.ASSIT_OLLAMA_MODEL = 'qwen2.5-coder:7b';
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434';
    try {
      expect(buildRegistry(cfg([])).size).toBe(0);
      expect(routesWithConfig(cfg([]))).toEqual({});
    } finally {
      process.env = saved;
    }
  });
});

describe('探测模型列表', () => {
  it('openai 用 Bearer，anthropic 用 x-api-key', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fake = async (url: string, init?: RequestInit): Promise<Response> => {
      seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      return res(200, { data: [{ id: 'b' }, { id: 'a' }] });
    };
    const a = await listModels(entry(), 'sk-1', fake);
    expect(a.models).toEqual(['a', 'b']);
    expect(seen[0]!.url).toBe('https://api.deepseek.com/v1/models');
    expect(seen[0]!.headers.authorization).toBe('Bearer sk-1');

    await listModels(entry({ protocol: 'anthropic', base_url: 'https://api.anthropic.com' }), 'sk-2', fake);
    expect(seen[1]!.headers['x-api-key']).toBe('sk-2');
    expect(seen[1]!.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('认 Ollama 原生口的 {models:[{name}]}', async () => {
    const r = await listModels(entry(), null, async () => res(200, { models: [{ name: 'qwen2.5' }] }));
    expect(r.models).toEqual(['qwen2.5']);
  });

  it('探不到不算失败，退回手填', async () => {
    const r = await listModels(entry(), null, async () => res(404, 'nope'));
    expect(r.models).toEqual([]);
    expect(r.note).toMatch(/404/);
  });

  it('网络异常翻译成能照做的一句话', async () => {
    const r = await listModels(entry({ base_url: 'http://127.0.0.1:1234' }), null, async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:1234');
    });
    expect(r.note).toMatch(/本机服务|端口/);
  });
});

describe('测试连接', () => {
  it('真发一次生成请求，而不是只探 /models', async () => {
    let hit = '';
    const r = await probeProvider(entry(), 'sk-1', async (url) => {
      hit = url;
      return res(200, { choices: [{ message: { content: '好' } }] });
    });
    expect(hit).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(r.ok).toBe(true);
    expect(r.detail).toMatch(/通了/);
  });

  it('anthropic 走 /messages 并解 content 块', async () => {
    const r = await probeProvider(
      entry({ protocol: 'anthropic', base_url: 'https://api.anthropic.com', model: 'claude-sonnet-5' }),
      'sk-2',
      async (url) => {
        expect(url).toBe('https://api.anthropic.com/v1/messages');
        return res(200, { content: [{ type: 'text', text: '好' }] });
      },
    );
    expect(r.ok).toBe(true);
  });

  it('模型不认 max_tokens：测试连接和真生成走同一条路，改发 max_completion_tokens 就通，不说「模型名不对」', async () => {
    // 2026-10-04 用户的接入点：生成那边修好了，测试连接自己拼请求照样 400、还怪模型名
    resetOpenaiQuirks();
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
      const b = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(b);
      return 'max_tokens' in b
        ? res(400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", param: 'max_tokens' } })
        : res(200, { choices: [{ message: { content: '好' } }] });
    };
    const e = entry({ base_url: 'https://api.example.test/v1', model: 'gpt-x', accepts_private: true });
    const r = await probeProvider(e, 'sk-1', fetchImpl);
    expect(r.ok).toBe(true);
    expect(r.detail).not.toMatch(/模型名/);
    expect(r.detail).toMatch(/允许了它处理私有内容/);
    expect(bodies.map((b) => 'max_completion_tokens' in b)).toEqual([false, true]);
    // 测试连接学到的，真生成第一下就用上
    const p = openaiProvider(providerSpecOf(e), () => 'sk-1', fetchImpl);
    expect((await p.complete({ prompt: 'hi', model: 'gpt-x', maxTokens: 300 })).text).toBe('好');
    expect(bodies).toHaveLength(3);
    resetOpenaiQuirks();
  });

  it('401 说的是 key，404 说的是地址或模型名', async () => {
    const a = await probeProvider(entry(), 'bad', async () => res(401, 'unauthorized'));
    expect(a.ok).toBe(false);
    expect(a.detail).toMatch(/key/i);

    const b = await probeProvider(entry(), 'sk', async () => res(404, 'not found'));
    expect(b.detail).toMatch(/v1|模型名/);
  });

  it('没填模型名时不发请求，直接说去填', async () => {
    let called = false;
    const r = await probeProvider(entry({ model: '' }), 'sk', async () => {
      called = true;
      return res(200, {});
    });
    expect(called).toBe(false);
    expect(r.ok).toBe(false);
  });

  it('通过时把「这个口能拿到多敏感的内容」一并说清楚', async () => {
    const cloud = await probeProvider(entry(), 'sk', async () =>
      res(200, { choices: [{ message: { content: '好' } }] }),
    );
    expect(cloud.detail).toMatch(/public/);
    const local = await probeProvider(entry({ base_url: 'http://127.0.0.1:1234' }), null, async () =>
      res(200, { choices: [{ message: { content: '好' } }] }),
    );
    expect(local.detail).toMatch(/本机|NDA/i);
  });
});
