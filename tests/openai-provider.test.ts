import { afterEach, describe, expect, it } from 'vitest';
import { openaiProvider, resetOpenaiQuirks, type ProviderSpec } from '@assit/core';

/**
 * OpenAI 协议的参数兼容（models/providers/openai.ts）。
 *
 * 新一代 OpenAI 模型不认 `max_tokens`、要 `max_completion_tokens`，有的只认默认 temperature；DeepSeek / Ollama
 * 这些兼容口只认 `max_tokens`。2026-10-04 用户的接入点就是前者，每个任务都 400。要证的是：
 * 被点名拒绝了才改、只改那一处、改过的记住；别的 400 不重试；推理模型想完没额度时说清楚，不回空字符串。
 */

const spec: ProviderSpec = { id: 'api:t', kind: 'api', max_visibility: 'public', model: 'm', endpoint: 'https://api.example.test/v1' };

type Body = Record<string, unknown>;

function fakeFetch(answer: (body: Body) => { status: number; json: unknown }) {
  const bodies: Body[] = [];
  const impl = async (_url: string, init?: { body?: string }): Promise<Response> => {
    const body = JSON.parse(init?.body ?? '{}') as Body;
    bodies.push(body);
    const a = answer(body);
    return new Response(JSON.stringify(a.json), { status: a.status });
  };
  return { impl: impl as unknown as typeof fetch, bodies };
}

const ok = { status: 200, json: { choices: [{ message: { content: '好' }, finish_reason: 'stop' }] } };
const req = { prompt: 'hi', model: 'm', maxTokens: 300, temperature: 0.2 };

afterEach(() => resetOpenaiQuirks());

describe('OpenAI 协议：被点名拒绝的参数才改', () => {
  it('不认 max_tokens：改发 max_completion_tokens（给推理留够额度），记住，下次第一下就对', async () => {
    const f = fakeFetch((b) => ('max_tokens' in b
      ? { status: 400, json: { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", param: 'max_tokens', code: 'unsupported_parameter' } } }
      : ok));
    const p = openaiProvider(spec, () => 'sk-x', f.impl);
    expect((await p.complete(req)).text).toBe('好');
    expect(f.bodies).toHaveLength(2);
    expect(f.bodies[1]).not.toHaveProperty('max_tokens');
    expect(f.bodies[1]!.max_completion_tokens).toBeGreaterThanOrEqual(8000);
    expect(f.bodies[1]!.temperature).toBe(0.2);
    await openaiProvider(spec, () => 'sk-x', f.impl).complete(req);
    expect(f.bodies).toHaveLength(3);
    expect(f.bodies[2]).toHaveProperty('max_completion_tokens');
  });

  it('只认 max_tokens 的兼容口（DeepSeek、Ollama）：照老写法一次就过，不发新参数', async () => {
    const f = fakeFetch(() => ok);
    await openaiProvider(spec, () => 'sk-x', f.impl).complete(req);
    expect(f.bodies).toEqual([expect.objectContaining({ max_tokens: 300, temperature: 0.2 })]);
    expect(f.bodies[0]).not.toHaveProperty('max_completion_tokens');
  });

  it('只认默认 temperature：去掉它再发', async () => {
    const f = fakeFetch((b) => ('temperature' in b
      ? { status: 400, json: { error: { message: "Unsupported value: 'temperature' does not support 0.2 with this model. Only the default (1) value is supported.", param: 'temperature' } } }
      : ok));
    expect((await openaiProvider(spec, () => 'sk-x', f.impl).complete(req)).text).toBe('好');
    expect(f.bodies).toHaveLength(2);
    expect(f.bodies[1]).not.toHaveProperty('temperature');
  });

  it('别的 400 不重试，原样报', async () => {
    const f = fakeFetch(() => ({ status: 400, json: { error: { message: 'Invalid model', param: 'model' } } }));
    await expect(openaiProvider(spec, () => 'sk-x', f.impl).complete(req)).rejects.toThrow(/api:t 拒绝了请求（400）：.*Invalid model/);
    expect(f.bodies).toHaveLength(1);
  });

  it('想完没额度、一个字没出来：说清楚，不回空字符串', async () => {
    const f = fakeFetch(() => ({ status: 200, json: { choices: [{ message: { content: '' }, finish_reason: 'length' }] } }));
    await expect(openaiProvider(spec, () => 'sk-x', f.impl).complete(req)).rejects.toThrow(/长度上限/);
  });
});
