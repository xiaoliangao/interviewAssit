import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PROVIDERS,
  DEFAULT_ROUTES,
  EMPTY_CONFIG,
  keyHint,
  listModels,
  normalizeBaseUrl,
  probeProvider,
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

  it('spec 的 id 前缀跟着推导结果走', () => {
    expect(providerSpecOf(entry()).id).toBe('api:deepseek');
    expect(providerSpecOf(entry({ base_url: 'http://127.0.0.1:1234' })).id).toBe('local:deepseek');
    expect(providerSpecOf(entry({ base_url: 'http://127.0.0.1:1234' })).max_visibility).toBe('nda');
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

  it('key 只回提示，不回原文', () => {
    expect(keyHint('sk-abcdefghijklmnop')).toBe('sk-…mnop');
    expect(keyHint(null)).toBeNull();
  });
});

describe('路由插入', () => {
  const cfg = (providers: ProviderEntry[]): ProviderConfig => ({ version: 1, providers });

  it('没配任何接入点时路由表原样不动', () => {
    expect(routesWithConfig(cfg([]))).toEqual(DEFAULT_ROUTES);
  });

  it('配了就真的用得上 —— 排在内置的前面', () => {
    const r = routesWithConfig(cfg([entry()]));
    expect(r.resume_rewrite.provider).toBe('api:deepseek');
    // 内置的那个仍然在降级链里。断言「还留着内置项」而不是它的具体 id ——
    // 默认接入点换过一次（去掉了从环境变量读 key 的 api:anthropic），
    // 钉死 id 的断言会因为改默认值而红，但它要测的其实是插入顺序
    expect(r.resume_rewrite.fallback).toContain(DEFAULT_ROUTES.resume_rewrite.provider);
  });

  it('代码解析和邮件分类让本机接入点优先', () => {
    const r = routesWithConfig(
      cfg([entry(), entry({ id: 'lmstudio', base_url: 'http://127.0.0.1:1234', model: 'qwen' })]),
    );
    expect(r.code_analysis.provider).toBe('local:lmstudio');
    expect(r.resume_rewrite.provider).toBe('api:deepseek');
  });

  it('没填模型名的不进链 —— 第一跳固定失败比没有更糟', () => {
    const r = routesWithConfig(cfg([entry({ model: '' })]));
    expect(r.resume_rewrite.provider).toBe(DEFAULT_ROUTES.resume_rewrite.provider);
    expect(r.resume_rewrite.provider).not.toBe('api:deepseek');
  });

  it('停用的不进链', () => {
    const r = routesWithConfig(cfg([entry({ enabled: false })]));
    expect(r.resume_rewrite.provider).toBe(DEFAULT_ROUTES.resume_rewrite.provider);
    expect(r.resume_rewrite.provider).not.toBe('api:deepseek');
  });

  it('内置接入点里没有任何从环境变量读 key 的云端出口', () => {
    // 从 env 捡 key 的 provider 会让恰好设过 ANTHROPIC_API_KEY 的人
    // 凭空多出一个他从没在界面上配过的云端出口
    for (const spec of DEFAULT_PROVIDERS) {
      expect(spec.kind, `${spec.id} 是内置的云端接入点`).toBe('local');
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
