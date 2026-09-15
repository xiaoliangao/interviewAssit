import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_WEIGHTS, Rubric } from '@assit/contract';
import {
  TECH_CATALOG,
  TECH_LEXICON,
  canonTech,
  catalogTerms,
  customTerms,
  normalizeStack,
  parseJob,
  scoreJob,
} from '@assit/core';

const rubric = (stack: string[], over: Record<string, unknown> = {}) =>
  Rubric.parse({
    profile: { degree: '本科', exp_years: 5, cities: ['杭州'], accept_remote: true, stack, ...over },
    caps: [
      { label: 'missing_core_stack', when: 'core_stack_below_half', final_score_max: 55 },
      { label: 'cannot_evaluate', when: 'core_stack_unknown', final_score_max: 40 },
    ],
  });

function score(jd: string, stack: string[], over: Record<string, unknown> = {}): ReturnType<typeof scoreJob> {
  const p = parseJob({ jdText: jd, companyName: '某某科技', extraTech: stack });
  return scoreJob({
    rubric: rubric(stack, over), rubricVersion: 't', profileVersion: 'p', jdText: jd,
    attrs: p.attrs, city: '杭州',
    salary: { min: null, max: null, months: null, monthsConfidence: 'unknown', raw: '' },
    outsourcingLikelihood: null,
  });
}

describe('可勾选的技术栈清单', () => {
  it('清单里的每一项都在 JD 解析的词表里', () => {
    // 这条是这份清单存在的全部意义：勾出来的词必须能和 JD 里抽出来的词对上。
    // 清单自己另写一份的话，你会勾到一个解析器根本不认的词 ——
    // 屏幕上填了，分数里算没命中，而且不报错。
    const vocab = new Set(TECH_LEXICON.map(canonTech));
    for (const t of catalogTerms()) {
      expect(vocab.has(t), `清单里的 ${t} 不在 TECH_LEXICON 里`).toBe(true);
    }
  });

  it('清单里没有重复项', () => {
    const all = catalogTerms();
    expect(new Set(all).size).toBe(all.length);
  });

  it('清单里存的是归一后的写法 —— 不出现 golang / k8s 这类别名', () => {
    for (const t of catalogTerms()) expect(canonTech(t)).toBe(t);
  });

  it('分组不空，且每组都有名字', () => {
    for (const g of TECH_CATALOG) {
      expect(g.label.length).toBeGreaterThan(0);
      expect(g.items.length).toBeGreaterThan(0);
    }
  });
});

describe('归一：两边都要过，只归一边等于没归一', () => {
  it('别名写法归到词表的写法', () => {
    expect(normalizeStack(['Golang', 'K8S', 'NodeJS', 'Postgres'])).toEqual([
      'go', 'kubernetes', 'node.js', 'postgresql',
    ]);
  });

  it('去重且保序', () => {
    expect(normalizeStack(['Go', 'golang', 'mysql', 'GO'])).toEqual(['go', 'mysql']);
  });

  it('云厂商的中英文是同一件事', () => {
    expect(canonTech('aliyun')).toBe('阿里云');
    expect(canonTech('Alibaba Cloud')).toBe('阿里云');
  });

  it('填 Golang 而 JD 写 Go，照样算命中', () => {
    // 归一之前这里是 0 分，而界面上你明明填了 Golang
    const t = score('任职要求：熟练掌握 Go 语言，熟悉 MySQL。', ['Golang', 'MySQL']);
    const c = t.components.core_stack!;
    expect(c.score).toBe(c.max_score);
  });

  it('自定义词不在清单里，但单独列得出来', () => {
    expect(customTerms(['go', '内部rpc框架'])).toEqual(['内部rpc框架']);
  });

  it('自定义词进 JD 解析的词表 —— 加了就能被匹配到', () => {
    const t = score('任职要求：熟悉 内部rpc框架 与 MySQL。', ['内部rpc框架', 'mysql']);
    const c = t.components.core_stack!;
    expect(c.score).toBe(c.max_score);
  });
});

describe('技术栈是选填的（非技术岗位也要能用）', () => {
  const jd = '任职要求：熟练掌握 Go，熟悉 MySQL 与 Redis。';

  it('没填技术栈时，这一维不适用 —— 不是 0 分', () => {
    const t = score(jd, []);
    expect(t.components.core_stack).toBeUndefined();
    expect(t.na_dims).toEqual(['core_stack']);
    // 没填 ≠ 岗位没披露。混成一种的话，界面会说「这个岗位披露得不全」，
    // 而这跟岗位一点关系都没有
    expect(t.unknown_dims).not.toContain('core_stack');
  });

  it('不触发任何和技术栈有关的封顶', () => {
    // 这是没填时最坏的后果：40 分的大头全员归零、全员触发封顶，
    // 所有岗位挤在同一个上限上 —— 看起来在打分，实际上已经不排序了
    const t = score(jd, []);
    expect(t.caps).not.toContain('missing_core_stack');
    expect(t.caps).not.toContain('cannot_evaluate');
    expect(t.capped_by).toBeNull();
  });

  it('不同岗位之间仍然分得出高低', () => {
    const good = score('岗位职责：销售管理。要求：双休，base 杭州。', [], { salary_floor_yuan: 20000 });
    const bad = score('岗位职责：销售管理。要求：大小周。base 北京。', [], { salary_floor_yuan: 20000 });
    expect(good.final_score).toBeGreaterThan(bad.final_score);
  });

  it('coverage 的分母里也不算这一维', () => {
    // 这份 JD 只披露得出 location。技术栈不适用时它整个从分母里拿掉，
    // 所以 coverage = location 的权重 / (总权重 - core_stack 的权重)。
    // 要是把它留在分母里当「未知」，就等于把「我没填技术栈」记成
    // 「这个岗位披露得不全」，而这跟岗位没有关系。
    //
    // 分母从权重表算，不写死 —— 加一个维度（比如后来加的 education）
    // 会让写死的那个数字过时，而它要测的逻辑其实没变。
    const total = Object.values(DEFAULT_WEIGHTS).reduce((a, b) => a + b, 0);
    const without = score(jd, []);
    expect(without.coverage).toBeCloseTo(
      DEFAULT_WEIGHTS.location / (total - DEFAULT_WEIGHTS.core_stack),
      2,
    );
  });

  it('填了就照常评 —— 选填不等于失效', () => {
    const t = score(jd, ['go', 'mysql', 'redis']);
    expect(t.na_dims ?? []).toEqual([]);
    expect(t.components.core_stack!.score).toBe(t.components.core_stack!.max_score);
  });

  it('JD 里一个技术词都没有时，仍然是 unknown 而不是不适用', () => {
    // 「你没填」和「这个岗位评不了」是两件事：前者不封顶，后者要封顶
    const t = score('岗位职责：负责区域销售目标达成，管理经销商。', ['go', 'mysql']);
    expect(t.unknown_dims).toContain('core_stack');
    expect(t.caps).toContain('cannot_evaluate');
  });
});

describe('rubric 表单存空技术栈存得住', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-stack-'));
    process.env.ASSIT_DATA_DIR = dir;
  });
  afterEach(() => {
    delete process.env.ASSIT_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('清空技术栈后写回文件的是空数组，不是把这一项整个丢掉', async () => {
    const { saveRubricDraft, scaffold, readRubricDraft } = await import('@assit/core');
    scaffold(false, ['rubric']);
    saveRubricDraft({ stack: [], cities: ['杭州'], target_roles: [] });
    expect(readRubricDraft().profile.stack).toEqual([]);
  });
});
