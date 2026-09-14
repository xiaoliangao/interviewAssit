import { describe, expect, it } from 'vitest';
import { Rubric } from '@assit/contract';
import {
  DEFAULT_DOMAIN,
  SWE,
  allDomains,
  domainOf,
  isKnownDomain,
  roleLabelIn,
  TECH_LEXICON,
  canonTech,
} from '../packages/core/src/index.js';

/**
 * 职业域的测试。
 *
 * 这一层的全部意义是「加一个职业域不用改调用方」，所以测的是边界：
 * 它能改什么、不能改什么、以及写错时会不会把应用弄挂。
 */

describe('职业域：只管填什么，不管怎么判', () => {
  it('默认是计算机', () => {
    expect(DEFAULT_DOMAIN).toBe('swe');
    expect(domainOf(undefined).id).toBe('swe');
    expect(domainOf(null).id).toBe('swe');
  });

  it('写了一个没实现的域，退回默认而不是抛错', () => {
    // 事实库里写了 'accounting' 时，应用要能打开 ——
    // 不能因为一个还没实现的职业名就让整个事实库读不出来
    expect(domainOf('accounting').id).toBe('swe');
    expect(isKnownDomain('accounting')).toBe(false);
    expect(isKnownDomain('swe')).toBe(true);
  });

  it('rubric 里 domain 默认填 swe', () => {
    const r = Rubric.parse({ profile: {} });
    expect(r.profile.domain).toBe('swe');
  });

  it('rubric 接受任意 domain 字符串 —— 校验在 domainOf，不在 schema', () => {
    // 如果 schema 用 enum 锁死，那么每加一个职业域都要改 contract 并做数据迁移。
    // 而「域名写错」的后果只是退回默认，不值得那个代价。
    const r = Rubric.parse({ profile: { domain: 'design' } });
    expect(r.profile.domain).toBe('design');
    expect(domainOf(r.profile.domain).id).toBe('swe');
  });
});

describe('计算机域', () => {
  it('职能中文标签齐全，没有漏掉的 value', () => {
    for (const r of SWE.roles) {
      expect(r.label, `${r.value} 没有中文标签`).toBeTruthy();
      expect(r.label).not.toBe(r.value);
    }
  });

  it('roleLabelIn 认不出来时返回原值，不返回 undefined', () => {
    expect(roleLabelIn(SWE, 'backend')).toBe('后端开发');
    expect(roleLabelIn(SWE, 'quant')).toBe('quant');
    expect(roleLabelIn(SWE, null)).toBe('未判定');
  });

  it('技能清单里每个词都在 JD 解析的词表里', () => {
    // 抄一份出来就会漂移，而漂移的后果是：你明明勾了某个技术，
    // 分数里却算没命中，且界面上完全看不出来
    const lex = new Set(TECH_LEXICON.map((t) => canonTech(t)));
    for (const g of SWE.skillGroups) {
      for (const item of g.items) {
        expect(lex.has(canonTech(item)), `${item} 不在词表里`).toBe(true);
      }
    }
  });

  it('只有计算机域有代码仓库这种证据', () => {
    expect(SWE.evidence.codeRepos).toBe(true);
    // 这一条决定界面上「代码仓库」那一整块出不出现。
    // 对会计、设计，接一个 git 仓库这句话本身就没有意义。
    for (const d of allDomains()) {
      if (d.id === 'swe') continue;
      expect(d.evidence.codeRepos).toBe(false);
    }
  });

  it('题型有说明 —— 光有名字选不出来', () => {
    expect(SWE.questionKinds.length).toBeGreaterThan(0);
    for (const k of SWE.questionKinds) expect(k.note.length).toBeGreaterThan(6);
  });
});

describe('扩展点的边界', () => {
  it('职业域接口里没有任何能改打分或闸门的字段', () => {
    // 一个能改闸门的扩展点，第一个被滥用的就是闸门本身 ——
    // 「我这行不需要边界声明」听起来永远很有道理。
    // 所以这条用字段名兜住：新增字段时会逼人重新想一遍。
    const allowed = new Set([
      'id', 'name', 'note', 'roles', 'roleLabels',
      'skillGroups', 'skillLabel', 'evidence', 'questionKinds',
    ]);
    for (const d of allDomains()) {
      for (const k of Object.keys(d)) {
        expect(allowed.has(k), `职业域多了一个字段 ${k} —— 它是不是在改骨架？`).toBe(true);
      }
    }
  });

  it('每个域都有一句说清覆盖谁的话', () => {
    for (const d of allDomains()) {
      expect(d.name.length).toBeGreaterThan(1);
      expect(d.note.length).toBeGreaterThan(8);
    }
  });
});
