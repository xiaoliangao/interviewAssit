import { describe, expect, it } from 'vitest';
import {
  EMPTY_CONFIG,
  NoProviderAvailable,
  PrivacyBlocked,
  buildRegistry,
  canHandle,
  complete,
  providerSpecOf,
  route,
} from '@assit/core';
import { registryOf } from './helpers.js';

const API = { id: 'api:anthropic', kind: 'api', max_visibility: 'public', model: 'm-api' } as const;
// 第二个云端接入点。用来验「链上全是云端时会怎样」
const API2 = { id: 'api:other', kind: 'api', max_visibility: 'public', model: 'm-api2' } as const;
const LOCAL = { id: 'local:ollama', kind: 'local', max_visibility: 'nda', model: 'm-local' } as const;

/**
 * 路由守门（plan §7.2 / §9.1）。
 *
 * 这组测试保护的是一条不能出错的规则：公司代码不许流到云端。
 * 靠用户在设置页选对模型是不够的 —— 人会忘，赶时间时尤其会忘。
 */
describe('路由守门：visibility 是闸门，不是提示', () => {
  it('没有任何内置接入点 —— 空配置下注册表是空的', () => {
    // 内置的东西你不知道它在：从环境变量读 key 的云端出口、写死模型名的本机槽位都去掉过。
    // 这条断言是那两次删除的回归：哪天再加一个内置的，它先红
    expect(buildRegistry(EMPTY_CONFIG).size).toBe(0);
  });

  it('只有本机接入点能处理 public 以上的载荷，云端最多到 private 且要显式打开', () => {
    const base = { label: '', protocol: 'openai' as const, model: 'm', enabled: true, accepts_recordings: false };
    const cases = [
      { e: { ...base, id: 'c', base_url: 'https://api.x.com', accepts_private: false }, max: 'public' },
      { e: { ...base, id: 'c', base_url: 'https://api.x.com', accepts_private: true }, max: 'private' },
      // 回环地址但没声明引擎：按 api 算，可能是一条转发到云端的中转
      { e: { ...base, id: 'l', base_url: 'http://127.0.0.1:11434', accepts_private: true }, max: 'private' },
      { e: { ...base, id: 'l', base_url: 'http://127.0.0.1:11434', accepts_private: false, local_engine: 'ollama' as const }, max: 'nda' },
    ];
    for (const { e, max } of cases) {
      const spec = providerSpecOf(e);
      expect(spec.max_visibility, `${e.base_url} accepts_private=${e.accepts_private}`).toBe(max);
      expect(spec.id.startsWith(spec.kind === 'local' ? 'local:' : 'api:')).toBe(true);
    }
  });

  it('不存在命令行接入点', () => {
    // 曾经支持探测本机的 claude / codex 命令行。它是个坏抽象：
    // 跑在本机、读起来像"本地"，实际上把内容发到云端；而它的模型、版本、
    // 计费、留存策略都在视野之外。要走云端就明确配一个 API 接入点。
    const spec = providerSpecOf({
      id: 'claude', label: '', protocol: 'anthropic', base_url: 'https://api.anthropic.com', model: 'm',
      enabled: true, accepts_private: false, accepts_recordings: false,
    });
    expect(spec.kind).toBe('api');
    expect(spec.id.startsWith('cli:')).toBe(false);
  });

  it('只有云端 provider 时，private 载荷抛 PrivacyBlocked', async () => {
    const registry = registryOf(API, API2);
    await expect(
      route('code_analysis', 'private', {
        registry,
        routes: { code_analysis: { provider: 'api:anthropic', fallback: ['api:other'] } },
      }),
    ).rejects.toBeInstanceOf(PrivacyBlocked);
  });

  it('nda 载荷同样被挡住', async () => {
    const registry = registryOf(API);
    await expect(
      route('resume_rewrite', 'nda', {
        registry,
        routes: { resume_rewrite: { provider: 'api:anthropic', fallback: [] } },
      }),
    ).rejects.toBeInstanceOf(PrivacyBlocked);
  });

  it('报错信息要能行动：说清楚谁挡了、该去配什么', async () => {
    const registry = registryOf(API, API2);
    try {
      await route('code_analysis', 'private', {
        registry,
        routes: { code_analysis: { provider: 'api:anthropic', fallback: ['api:other'] } },
      });
      expect.unreachable('应该抛 PrivacyBlocked');
    } catch (e) {
      const err = e as PrivacyBlocked;
      expect(err.rejected.map((r) => r.id).sort()).toEqual(['api:anthropic', 'api:other']);
      // private 的出路是**给某个接入点打开开关**，不是只能去装本机模型 ——
      // 「私有是你自己的东西，你有权决定它去哪」。这句话是界面上唯一
      // 告诉人下一步做什么的地方，指错方向就等于没写
      expect(err.message).toContain('允许处理私有内容');
      expect(err.message).toContain('本地模型');
    }
  });

  it('保密级的出路和私有级不一样，错误信息不能混成一句', async () => {
    // nda 是你对别人的承诺，云端接入点永远到不了，没有开关。
    // 这时候再让人「去打开允许处理私有内容」是把人往错的方向指
    const registry = registryOf(API, API2);
    try {
      await route('interview_chat', 'nda', {
        registry,
        routes: { interview_chat: { provider: 'api:anthropic', fallback: ['api:other'] } },
      });
      expect.unreachable('应该抛 PrivacyBlocked');
    } catch (e) {
      const err = e as PrivacyBlocked;
      expect(err.message).toContain('不能发送到云端');
      expect(err.message).not.toContain('允许处理私有内容');
    }
  });

  it('降级链跳过不合格的 provider，而不是「降级到弱模型」', async () => {
    // 首选是云端且载荷是 private -> 不是退而求其次用它，是直接跳过
    const registry = registryOf(API, API2, LOCAL);
    const d = await route('code_analysis', 'private', {
      registry,
      routes: {
        code_analysis: { provider: 'api:anthropic', fallback: ['api:other', 'local:ollama'] },
      },
    });
    expect(d.provider.spec.id).toBe('local:ollama');
    expect(d.skippedForPrivacy.map((s) => s.id)).toEqual(['api:anthropic', 'api:other']);
  });

  it('public 载荷正常走首选，不会被无谓地推到本地模型', async () => {
    const registry = registryOf(API, API2, LOCAL);
    const d = await route('site_finder', 'public', {
      registry,
      routes: { site_finder: { provider: 'api:anthropic', fallback: ['local:ollama'] } },
    });
    expect(d.provider.spec.id).toBe('api:anthropic');
    expect(d.skippedForPrivacy).toEqual([]);
  });

  it('不可用的 provider 顺着降级链往下走', async () => {
    const registry = registryOf({ ...API, available: false }, API2);
    const d = await route('site_finder', 'public', {
      registry,
      routes: { site_finder: { provider: 'api:anthropic', fallback: ['api:other'] } },
    });
    expect(d.provider.spec.id).toBe('api:other');
    expect(d.skippedForAvailability).toEqual(['api:anthropic']);
  });

  it('「没配 key」和「敏感级不够」是两种错误，不能混成一种', async () => {
    // 混成一个错误的话，你分不清该装 ollama 还是该填 API key
    const empty = registryOf({ ...API, available: false });
    await expect(
      route('site_finder', 'public', {
        registry: empty,
        routes: { site_finder: { provider: 'api:anthropic', fallback: [] } },
      }),
    ).rejects.toBeInstanceOf(NoProviderAvailable);
  });

  it('canHandle 的偏序：public < private < nda', () => {
    expect(canHandle(API, 'public')).toBe(true);
    expect(canHandle(API, 'private')).toBe(false);
    expect(canHandle(API, 'nda')).toBe(false);
    expect(canHandle(LOCAL, 'public')).toBe(true);
    expect(canHandle(LOCAL, 'private')).toBe(true);
    expect(canHandle(LOCAL, 'nda')).toBe(true);
  });

  it('complete() 走的是同一个闸门 —— 没有旁路', async () => {
    // 这条最重要：拦截必须在唯一入口上，而不是散落在各个调用点
    const registry = registryOf(API);
    await expect(
      complete(
        { task: 'code_analysis', visibility: 'private', prompt: 'func Deduct() {}' },
        { registry, routes: { code_analysis: { provider: 'api:anthropic', fallback: [] } } },
      ),
    ).rejects.toBeInstanceOf(PrivacyBlocked);
  });
});

describe('脱敏与路由的分工（P0 回归）', () => {
  /**
   * 这条断言守的是一条曾经破掉的边界：
   * 路由层管「发给谁」，脱敏管「内容里有没有密钥形态」。
   * 混在一起的写法（按 visibility 挑结构性脱敏级别）会让 private 载荷
   * 到达模型时只剩一句「… (N 行实现已省略)」，而且不报错。
   */
  it('private 的自然语言载荷原样到达 provider', async () => {
    let seen = '';
    const spec = {
      id: 'local:test', kind: 'local' as const, max_visibility: 'nda' as const, model: 'm',
    };
    const registry = new Map([['local:test', {
      spec,
      isAvailable: () => true,
      async complete(req: { prompt: string }) { seen = req.prompt; return { text: 'ok' }; },
    }]]);

    const prompt = '面试官问：扣减这块你怎么处理并发超卖？\n他答：先用 Redis 锁，后来换成乐观锁。';
    await complete(
      { task: 'interview_chat', visibility: 'private', prompt, noCache: true },
      { registry: registry as never, routes: { interview_chat: { provider: 'local:test', fallback: [] } } },
    );
    expect(seen).toBe(prompt);
  });

  it('但密钥照样被抹掉 —— 地板对任何 visibility 都跑', async () => {
    let seen = '';
    const spec = {
      id: 'local:test', kind: 'local' as const, max_visibility: 'nda' as const, model: 'm',
    };
    const registry = new Map([['local:test', {
      spec,
      isAvailable: () => true,
      async complete(req: { prompt: string }) { seen = req.prompt; return { text: 'ok' }; },
    }]]);

    await complete(
      { task: 'interview_chat', visibility: 'public', prompt: '我的 key 是 AKIA1234567890ABCDEF', noCache: true },
      { registry: registry as never, routes: { interview_chat: { provider: 'local:test', fallback: [] } } },
    );
    expect(seen).toContain('«AWS_KEY»');
    expect(seen).not.toContain('AKIA1234567890ABCDEF');
  });
});
