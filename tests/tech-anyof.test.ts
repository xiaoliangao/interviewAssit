import { describe, expect, it } from 'vitest';
import { Rubric } from '@assit/contract';
import { parseJob, parseTechRequirements, scoreJob } from '@assit/core';

const rubric = (stack: string[]) =>
  Rubric.parse({
    profile: { degree: '本科', exp_years: 5, cities: ['杭州'], accept_remote: true, stack },
  });

function score(jd: string, stack: string[]): ReturnType<typeof scoreJob> {
  const p = parseJob({ jdText: jd, companyName: '某某科技' });
  return scoreJob({
    rubric: rubric(stack), rubricVersion: 't', profileVersion: 'p', jdText: jd,
    attrs: p.attrs, city: '杭州',
    salary: { min: null, max: null, months: null, monthsConfidence: 'unknown', raw: '' },
    outsourcingLikelihood: null,
  });
}

describe('「至少一门」不是「全都要」', () => {
  it('任选组里的技术词归成一组，不各自成项', () => {
    const r = parseTechRequirements('熟悉 Java / Go / Python 中至少一门；熟悉 MySQL。');
    expect(r.anyOf).toEqual([['go', 'java', 'python']]);
    expect(r.all).toEqual(['mysql']);
  });

  it('几种常见写法都认', () => {
    for (const sent of [
      '掌握 Java、Go 之一',
      '熟悉 Kafka 或 RocketMQ 任一',
      'familiar with one of Java, Go',
      '精通 Java、Python 其中之一',
    ]) {
      expect(parseTechRequirements(sent).anyOf.length, sent).toBe(1);
    }
  });

  it('「者优先」归加分，不进分母', () => {
    const r = parseTechRequirements('精通 Go；有 Kubernetes 经验者优先。');
    expect(r.all).toEqual(['go']);
    expect(r.nice).toEqual(['kubernetes']);
  });

  it('只会一门也算完全满足 —— 这正是压分的那个洞', () => {
    const jd = '任职要求：熟悉 Java / Go / Python 中至少一门；熟悉 MySQL。';
    const t = score(jd, ['go', 'mysql']);
    const c = t.components.core_stack!;
    expect(c.score).toBe(c.max_score);
    expect(c.evidence).toContain('任选组1');
  });

  it('按旧口径（三项全要）本会掉到一半以下并触发封顶', () => {
    // 同一份 JD、同一个人：分母该是 2（一组任选 + 一项必需），不是 4
    const jd = '任职要求：熟悉 Java / Go / Python 中至少一门；熟悉 MySQL。';
    const t = score(jd, ['go', 'mysql']);
    expect(t.caps).not.toContain('missing_core_stack');
    expect(t.capped_by).toBeNull();
  });

  it('任选组一个都不会，仍然算没命中这一项', () => {
    const jd = '任职要求：熟悉 Java / Go / Python 中至少一门；熟悉 MySQL。';
    const c = score(jd, ['mysql']).components.core_stack!;
    expect(c.score).toBe(Math.round(c.max_score / 2));
    expect(c.evidence).toContain('✗');
  });

  it('加分项没命中不影响判定，命中了加一点', () => {
    const jd = '任职要求：精通 Go；有 Kubernetes 经验者优先。';
    const without = score(jd, ['go']).components.core_stack!;
    const with_ = score(jd, ['go', 'kubernetes']).components.core_stack!;
    expect(without.score).toBe(without.max_score); // 没 K8s 照样满分
    expect(with_.score).toBe(with_.max_score);     // 加分不会超出上限
  });

  it('证据仍然指得回 JD 原文 —— 否则这一维会被子串校验作废', () => {
    const jd = '任职要求：熟悉 Java / Go / Python 中至少一门；熟悉 MySQL。';
    const t = score(jd, ['go', 'mysql']);
    expect(t.components.core_stack).toBeDefined();
    expect(t.components.core_stack!.suspicious).toBeUndefined();
    expect(t.unknown_dims).not.toContain('core_stack');
  });

  it('一个词既被单独要求又出现在任选组里时，必需赢', () => {
    const r = parseTechRequirements('精通 Go；熟悉 Go、Java 之一。');
    expect(r.all).toContain('go');
    expect(r.anyOf.flat()).not.toContain('go');
  });

  it('「至少掌握一门 Java」只有一个候选，是必需不是任选', () => {
    const r = parseTechRequirements('至少掌握一门 Java。');
    expect(r.anyOf).toHaveLength(0);
    expect(r.all).toEqual(['java']);
  });
});
