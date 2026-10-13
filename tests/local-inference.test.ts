import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_CONFIG,
  NoProviderAvailable,
  PrivacyBlocked,
  buildRegistry,
  chooseLocalModel,
  complete,
  detectLocalEngines,
  localInferenceStatus,
  providerSpecOf,
  providersFile,
  readProviderConfig,
  route,
  routesWithConfig,
  saveProviderConfig,
  useLocalModel,
  type FetchLike,
  type ProviderConfig,
  type ProviderEntry,
} from '@assit/core';

/**
 * 本机推理守门。
 *
 * 设置页曾经列着一个内置接入点「local:ollama　qwen2.5-coder:7b　没装」——
 * 用户本机什么都没装，却被点名了一个从没选过的模型。这里钉住三件事：
 *   1. 探测只看、只碰 127.0.0.1，从不替人写配置、不替人挑模型
 *   2. 人挑了之后，路由能用它处理保密级任务（引擎声明跟着写上）
 *   3. 没有本机推理时，保密级任务的报错把人引到「本机推理」那一栏
 *
 * 全部走假的 fetch：测试不连本机任何端口，也不装任何东西。
 */

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-local-'));
  process.env.ASSIT_DATA_DIR = dir;
});
afterEach(() => {
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const refused = (): never => {
  throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
};

const OLLAMA_TAGS = {
  models: [
    { name: 'qwen3:8b', details: { family: 'qwen3' } },
    { name: 'llama3.1:8b', details: { family: 'llama' } },
    // 嵌入模型不会对话，挑了它第一次生成就失败
    { name: 'nomic-embed-text:latest', details: { family: 'nomic-bert' } },
  ],
};
const LMSTUDIO_MODELS = {
  object: 'list',
  data: [
    { id: 'qwen2.5-7b-instruct', object: 'model' },
    { id: 'text-embedding-nomic-embed-text-v1.5', object: 'model' },
  ],
};

/**
 * 一台假机器。`ollama` / `lmstudio` 决定那两个端口上有没有东西；
 * 记下每一个被问到的网址，好断言「探测从不离开 127.0.0.1」。
 */
function machine(opts: { ollama?: boolean; lmstudio?: boolean; chat?: (url: string, body: any) => unknown } = {}) {
  const seen: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    seen.push(url);
    const u = new URL(url);
    const up = (u.port === '11434' && opts.ollama) || (u.port === '1234' && opts.lmstudio);
    if (!up) refused();
    if (u.pathname === '/api/tags' && u.port === '11434') return json(OLLAMA_TAGS);
    if (u.pathname === '/v1/models') return json(u.port === '1234' ? LMSTUDIO_MODELS : { data: [] });
    if (u.pathname === '/v1/chat/completions' && opts.chat) {
      return json(opts.chat(url, JSON.parse(String(init?.body ?? '{}'))));
    }
    return json({ error: 'not found' }, 404);
  };
  return { fetchImpl, seen };
}

const cloud = (over: Partial<ProviderEntry> = {}): ProviderEntry => ({
  id: 'deepseek',
  label: '深度求索',
  protocol: 'openai',
  base_url: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  enabled: true,
  accepts_private: true,
  accepts_recordings: false,
  ...over,
});
const cfg = (providers: ProviderEntry[]): ProviderConfig => ({ version: 1, providers });
/** 假网络 + 假钥匙串。本机接入点生成前也会去钥匙串找 key —— 测试一个都不该碰真的 */
const deps = (fetchImpl: FetchLike) => ({ fetchImpl, readKey: () => null });

describe('探测：只看，不写，不挑', () => {
  it('什么都没装：两家都没开，没有模型，也不报错', async () => {
    const m = machine();
    const r = await detectLocalEngines(m.fetchImpl);
    expect(r).toEqual([
      { engine: 'ollama', running: false, models: [] },
      { engine: 'lmstudio', running: false, models: [] },
    ]);
    const st = await localInferenceStatus(EMPTY_CONFIG, m.fetchImpl);
    expect(st.configured).toBe(false);
    expect(st.engines.every((e) => e.chosen === null)).toBe(true);
    // 「没检测到」时界面要能给出去哪装 —— 官网地址从 core 来，外壳不写死
    expect(st.engines.map((e) => e.site)).toEqual(['https://ollama.com/download', 'https://lmstudio.ai']);
  });

  it('只有 Ollama：列出拉过的模型，嵌入模型筛掉，顺序照 Ollama 给的', async () => {
    const r = await detectLocalEngines(machine({ ollama: true }).fetchImpl);
    expect(r[0]).toEqual({ engine: 'ollama', running: true, models: ['qwen3:8b', 'llama3.1:8b'] });
    expect(r[1]!.running).toBe(false);
  });

  it('只有 LM Studio：认 OpenAI 兼容口的 /v1/models', async () => {
    const r = await detectLocalEngines(machine({ lmstudio: true }).fetchImpl);
    expect(r[0]!.running).toBe(false);
    expect(r[1]).toEqual({ engine: 'lmstudio', running: true, models: ['qwen2.5-7b-instruct'] });
  });

  it('两家都开着：各列各的', async () => {
    const r = await detectLocalEngines(machine({ ollama: true, lmstudio: true }).fetchImpl);
    expect(r.map((e) => [e.engine, e.running, e.models.length])).toEqual([
      ['ollama', true, 2],
      ['lmstudio', true, 1],
    ]);
  });

  it('端口上回了 200 但不是这一家的样子，不算检测到', async () => {
    // 11434 上随便一个什么服务回了一页 HTML，不等于那是 Ollama
    const odd: FetchLike = async () => new Response('<html>hi</html>', { status: 200 });
    const r = await detectLocalEngines(odd);
    expect(r.every((e) => !e.running)).toBe(true);
    const wrongShape: FetchLike = async () => json({ hello: 'world' });
    expect((await detectLocalEngines(wrongShape)).every((e) => !e.running)).toBe(true);
  });

  it('探测只碰 127.0.0.1', async () => {
    const m = machine({ ollama: true, lmstudio: true });
    await localInferenceStatus(EMPTY_CONFIG, m.fetchImpl);
    expect(m.seen.length).toBeGreaterThan(0);
    for (const u of m.seen) expect(new URL(u).hostname).toBe('127.0.0.1');
  });

  it('没选模型时不会默默挑一个：探到了 Ollama，配置照样是空的，路由照样没有它', async () => {
    const m = machine({ ollama: true });
    const st = await localInferenceStatus(EMPTY_CONFIG, m.fetchImpl);
    expect(st.engines[0]!.running).toBe(true);
    expect(st.engines[0]!.chosen).toBeNull();
    expect(st.configured).toBe(false);
    // 探测不写文件
    expect(fs.existsSync(providersFile())).toBe(false);
    // 路由里也没有任何本机接入点可选
    expect(buildRegistry(readProviderConfig(), deps(m.fetchImpl)).size).toBe(0);
    expect(routesWithConfig(readProviderConfig())).toEqual({});
    await expect(route('code_analysis', 'nda', { registry: buildRegistry(EMPTY_CONFIG, deps(m.fetchImpl)) }))
      .rejects.toBeInstanceOf(NoProviderAvailable);
  });
});

describe('选模型：写进接入点配置，带上引擎声明', () => {
  it('新建一条：回环地址 + local_engine，按本机算、够得上保密级', () => {
    const { cfg: next, id } = chooseLocalModel(EMPTY_CONFIG, 'ollama', 'qwen3:8b');
    expect(id).toBe('ollama');
    const e = next.providers[0]!;
    expect(e).toMatchObject({
      protocol: 'openai', base_url: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b',
      local_engine: 'ollama', enabled: true,
    });
    const spec = providerSpecOf(e);
    expect(spec.id).toBe('local:ollama');
    expect(spec.max_visibility).toBe('nda');
  });

  it('已经有指着这个端口的条目就改它，不再加第二条', () => {
    // 手动加过一个回环地址、但没说明跑的是什么 —— 那时它按 public 算
    const mine = cloud({
      id: 'my-ollama', label: '我的', base_url: 'http://localhost:11434', model: 'old', accepts_private: false,
    });
    expect(providerSpecOf(mine).kind).toBe('api');
    const { cfg: next, id } = chooseLocalModel(cfg([cloud(), mine]), 'ollama', 'qwen3:8b');
    expect(id).toBe('my-ollama');
    expect(next.providers).toHaveLength(2);
    expect(next.providers[1]).toMatchObject({ id: 'my-ollama', label: '我的', model: 'qwen3:8b', local_engine: 'ollama' });
    expect(providerSpecOf(next.providers[1]!).max_visibility).toBe('nda');
  });

  it('id 被别的接入点占了就换一个，不覆盖', () => {
    const taken = cloud({ id: 'lmstudio', base_url: 'https://example.com' });
    const { cfg: next, id } = chooseLocalModel(cfg([taken]), 'lmstudio', 'qwen2.5-7b-instruct');
    expect(id).toBe('lmstudio-2');
    expect(next.providers[0]).toEqual(taken);
  });

  it('空模型名不收', () => {
    expect(() => chooseLocalModel(EMPTY_CONFIG, 'ollama', '  ')).toThrow(/选一个模型/);
  });

  it('只收此刻真有的模型：没开的不收，列表里没有的不收', async () => {
    await expect(useLocalModel('ollama', 'qwen3:8b', { fetchImpl: machine().fetchImpl }))
      .rejects.toThrow(/没开/);
    await expect(useLocalModel('ollama', 'qwen2.5-coder:7b', { fetchImpl: machine({ ollama: true }).fetchImpl }))
      .rejects.toThrow(/没有「qwen2.5-coder:7b」/);
    // 嵌入模型探得到但不在可选列表里
    await expect(useLocalModel('ollama', 'nomic-embed-text:latest', { fetchImpl: machine({ ollama: true }).fetchImpl }))
      .rejects.toThrow(/没有/);
    expect(fs.existsSync(providersFile())).toBe(false);
    await expect(useLocalModel('vllm' as never, 'x', { fetchImpl: machine().fetchImpl })).rejects.toThrow(/不支持的本地模型服务/);
  });

  it('选了之后设置页认得出来；模型被删了要说出来', async () => {
    const m = machine({ ollama: true });
    await useLocalModel('ollama', 'llama3.1:8b', { fetchImpl: m.fetchImpl });
    const st = await localInferenceStatus(readProviderConfig(), m.fetchImpl);
    expect(st.configured).toBe(true);
    expect(st.engines[0]!.chosen).toMatchObject({ id: 'ollama', model: 'llama3.1:8b', missing: false });

    const gone = chooseLocalModel(readProviderConfig(), 'ollama', 'deleted:1b').cfg;
    expect((await localInferenceStatus(gone, m.fetchImpl)).engines[0]!.chosen?.missing).toBe(true);
    // 没开时无从判断，不说「已经没有了」
    expect((await localInferenceStatus(gone, machine().fetchImpl)).engines[0]!.chosen?.missing).toBe(false);
  });

  it('没声明引擎的回环条目不算「选过」：路由按 public 对待它，这里也不能说你选了 Ollama', async () => {
    const undeclared = cloud({ id: 'x', base_url: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b', accepts_private: false });
    const st = await localInferenceStatus(cfg([undeclared]), machine({ ollama: true }).fetchImpl);
    expect(st.engines[0]!.chosen).toBeNull();
    expect(st.configured).toBe(false);
  });
});

describe('路由：选了就能处理保密级；没有时报错指向本机推理', () => {
  it('选模型后，保密级任务走它 —— 请求发到 127.0.0.1，带着选的那个模型名', async () => {
    const asked: { url: string; model: string }[] = [];
    const m = machine({
      ollama: true,
      chat: (url, body) => {
        asked.push({ url, model: body.model });
        return { choices: [{ message: { content: '好' } }] };
      },
    });
    await useLocalModel('ollama', 'qwen3:8b', { fetchImpl: m.fetchImpl });
    // 再配一个打开了私有开关的云端接入点：它够不上 nda，必须被跳过
    const c = readProviderConfig();
    c.providers.unshift(cloud());
    saveProviderConfig(c);

    const conf = readProviderConfig();
    const registry = buildRegistry(conf, deps(m.fetchImpl));
    const routes = routesWithConfig(conf);
    const d = await route('resume_rewrite', 'nda', { registry, routes });
    expect(d.provider.spec.id).toBe('local:ollama');
    expect(d.skippedForPrivacy.map((s) => s.id)).toEqual(['api:deepseek']);

    const r = await complete({ task: 'interview_chat', visibility: 'nda', prompt: '保密的东西', noCache: true }, { registry, routes });
    expect(r).toMatchObject({ provider: 'local:ollama', model: 'qwen3:8b', text: '好' });
    expect(asked).toEqual([{ url: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen3:8b' }]);
  });

  it('LM Studio 同样走得通', async () => {
    const m = machine({ lmstudio: true, chat: () => ({ choices: [{ message: { content: '好' } }] }) });
    await useLocalModel('lmstudio', 'qwen2.5-7b-instruct', { fetchImpl: m.fetchImpl });
    const conf = readProviderConfig();
    const d = await route('code_analysis', 'nda', { registry: buildRegistry(conf, deps(m.fetchImpl)), routes: routesWithConfig(conf) });
    expect(d.provider.spec).toMatchObject({ id: 'local:lmstudio', model: 'qwen2.5-7b-instruct', max_visibility: 'nda' });
  });

  it('什么都没配：保密级报 NoProviderAvailable，话说的是去「本机推理」装一个，不是去配 key', async () => {
    const err = await route('code_analysis', 'nda', { registry: new Map(), routes: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(NoProviderAvailable);
    expect(err.message).toContain('本地模型');
    expect(err.message).toContain('Ollama');
    expect(err.message).toContain('只能由本地模型处理');
    // 公开级的同一种错误说的是另一条出路
    const pub = await route('site_finder', 'public', { registry: new Map(), routes: {} }).catch((e) => e);
    expect(pub).toBeInstanceOf(NoProviderAvailable);
    expect(pub.message).not.toContain('保密');
    expect(pub.message).toContain('添加模型服务');
  });

  it('只有云端：保密级报 PrivacyBlocked，并指向本机推理；界面文案里没有命令', async () => {
    const conf = cfg([cloud()]);
    const err = await route('resume_rewrite', 'nda', {
      registry: buildRegistry(conf, deps(machine().fetchImpl)), routes: routesWithConfig(conf),
    }).catch((e) => e);
    expect(err).toBeInstanceOf(PrivacyBlocked);
    expect(err.message).toContain('不能发送到云端');
    expect(err.message).toContain('「设置 → 本地模型」');
    expect(err.message).not.toMatch(/brew|ollama pull|assit /);
  });

  it('选过本机模型但它没开：不可用的跳过（不是硬发过去），报错说「连不上」而不是「去装」', async () => {
    const conf = chooseLocalModel(cfg([cloud()]), 'ollama', 'qwen3:8b').cfg;
    const m = machine(); // 11434 上没东西
    const registry = buildRegistry(conf, deps(m.fetchImpl));
    const routes = routesWithConfig(conf);
    // 云端的「可用」要读钥匙串里的 key —— 测试不碰钥匙串，当它配好了；本机的照真的探
    const availability = (id: string) => (id.startsWith('api:') ? true : registry.get(id)!.isAvailable());

    const nda = await route('code_analysis', 'nda', { registry, routes, availability }).catch((e) => e);
    expect(nda).toBeInstanceOf(PrivacyBlocked);
    expect(nda.localDown).toEqual(['local:ollama']);
    expect(nda.message).toContain('无法连接');
    expect(nda.message).not.toContain('装 Ollama 或 LM Studio');
    // 没有生成请求被发出去：只问过「端口上有没有东西」
    expect(m.seen.every((u) => !u.endsWith('/chat/completions'))).toBe(true);

    // 私有内容可以退到打开了私有开关的云端 —— 那是用户自己的声明，跳过不是降级
    const priv = await route('code_analysis', 'private', { registry, routes, availability });
    expect(priv.provider.spec.id).toBe('api:deepseek');
    expect(priv.skippedForAvailability).toEqual(['local:ollama']);

    // 只有本机这一个、而且没开：NoProviderAvailable，同样说「连不上」
    const only = chooseLocalModel(EMPTY_CONFIG, 'ollama', 'qwen3:8b').cfg;
    const e2 = await route('code_analysis', 'nda', {
      registry: buildRegistry(only, deps(m.fetchImpl)), routes: routesWithConfig(only),
    }).catch((e) => e);
    expect(e2).toBeInstanceOf(NoProviderAvailable);
    expect(e2.message).toContain('无法连接');
  });

  it('没声明引擎的回环地址按 api 算：保密级不交给它', async () => {
    const undeclared = cloud({ id: 'x', base_url: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b', accepts_private: false });
    const conf = cfg([undeclared]);
    const err = await route('code_analysis', 'nda', {
      registry: buildRegistry(conf, deps(machine({ ollama: true }).fetchImpl)), routes: routesWithConfig(conf),
    }).catch((e) => e);
    expect(err).toBeInstanceOf(PrivacyBlocked);
    expect(err.rejected).toEqual([{ id: 'api:x', max: 'public' }]);
  });
});
