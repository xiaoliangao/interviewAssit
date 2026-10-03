import { describe, expect, it } from 'vitest';
import { Rubric } from '@assit/contract';
import {
  annualTotal,
  coverage,
  degreeRank,
  parseEducation,
  parseExperience,
  parseJob,
  parseOutsourcing,
  parseSalary,
  parseSchedule,
  parseTechStack,
  scoreJob,
} from '@assit/core';

/**
 * 三态解析。贯穿全部用例的一条：推不出来就是 unknown，不许填默认值。
 *
 * 「JD 没写学历 → 默认不限」这种写法会系统性地给信息披露少的岗位加分，
 * 而那恰好是最该警惕的一批岗位。
 */

describe('薪资解析：每个平台写法都不一样', () => {
  const cases: [string, number | null, number | null, number | null][] = [
    ['25-40K·15薪', 25000, 40000, 15],
    ['25-40K', 25000, 40000, 12],
    ['2.5-4万/月', 25000, 40000, 12],
    ['8k-12k', 8000, 12000, 12],
    ['15000-25000元/月', 15000, 25000, 12],
    ['30K·16薪', 30000, 30000, 16],
    ['40-60K·15薪', 40000, 60000, 15],
    ['￥20,000-35,000', 20000, 35000, 12],
  ];
  for (const [raw, min, max, months] of cases) {
    it(`解析 ${raw}`, () => {
      const s = parseSalary(raw);
      expect([s.min, s.max, s.months]).toEqual([min, max, months]);
    });
  }

  it('实习的按天、按时折成月薪：数字本身是元，不当成 K', () => {
    // 以前「200-300元/天」被读成 200K-300K 月薪，年包三百万、薪资项满分
    const d = parseSalary('200-300元/天');
    expect([d.min, d.max]).toEqual([Math.round(200 * 21.75), Math.round(300 * 21.75)]);
    expect(d.monthsConfidence).toBe('inferred');
    expect(annualTotal(d)).toBeLessThan(100_000);

    expect(parseSalary('150元/天').min).toBe(Math.round(150 * 21.75));
    expect(parseSalary('25-30元/时').min).toBe(Math.round(25 * 8 * 21.75));
    // 写明按月的不受影响
    expect(parseSalary('4000-6000元/月').min).toBe(4000);
    expect(parseSalary('8000元').min).toBe(8000);
  });

  it('日薪进打分：按折算后的月薪比，证据里写明是折算的', () => {
    const r = Rubric.parse({
      profile: { degree: '本科', exp_years: 0, cities: ['杭州'], accept_remote: true, stack: [],
        salary_floor_yuan: 4000, salary_target_yuan: 6000 },
    });
    const jd = '岗位职责：后端开发实习。';
    const t = scoreJob({
      rubric: r, rubricVersion: 't', profileVersion: 'p', jdText: jd,
      attrs: parseJob({ jdText: jd, companyName: '某某科技' }).attrs, city: '杭州',
      salary: parseSalary('200-300元/天'), outsourcingLikelihood: null,
    });
    const sal = t.components.salary!;
    // 月中位 250×21.75≈5438，在下限 4000 和目标 6000 之间 —— 不是满分，也不是 0
    expect(sal.score).toBeGreaterThan(0);
    expect(sal.score).toBeLessThan(sal.max_score);
    expect(sal.evidence).toContain('按每月 21.75 个计薪日折算');
    expect(sal.evidence).toContain('年包约 6.5 万');
  });

  it('年薪换算回月薪', () => {
    const s = parseSalary('年薪50-70万');
    expect(s.min).toBe(Math.round((50 * 10000) / 12));
    expect(s.max).toBe(Math.round((70 * 10000) / 12));
  });

  it('「面议」就是未知，不编一个中位数', () => {
    // 硬编中位数会让这个岗位混进你的高分列表
    for (const raw of ['面议', '薪资面议', '待遇从优', 'Competitive', '']) {
      const s = parseSalary(raw);
      expect(s.min, raw).toBeNull();
      expect(s.months, raw).toBeNull();
    }
  });

  it('只给月薪不给薪数时按 12 算，但标 inferred', () => {
    const s = parseSalary('25-40K');
    expect(s.months).toBe(12);
    expect(s.monthsConfidence).toBe('inferred');

    const s2 = parseSalary('25-40K·15薪');
    expect(s2.monthsConfidence).toBe('explicit_jd');
  });

  it('数字后面跟的是人数/年限/年龄时不当薪资', () => {
    // 采集到脏数据或粘错字段时，这些会被读成钱，然后一路参与打分
    for (const junk of ['3-5人团队', '5年以上经验', '25-35岁', '3-6个月试用期']) {
      expect(parseSalary(junk).min, junk).toBeNull();
    }
  });

  it('没有金额单位时，只认已经是「元」量级的裸数字', () => {
    expect(parseSalary('25000-40000').min).toBe(25000);
    expect(parseSalary('3-5').min).toBeNull();
  });

  it('区间写反了自动纠正', () => {
    const s = parseSalary('40-25K');
    expect([s.min, s.max]).toEqual([25000, 40000]);
  });

  it('年总包用于跨薪数比较', () => {
    // 25-40K·15薪 的年包高于 30-45K·12薪，光看月薪区间看不出来
    const a = annualTotal(parseSalary('25-40K·15薪'))!;
    const b = annualTotal(parseSalary('30-45K'))!;
    expect(a).toBeGreaterThan(b);
    expect(annualTotal(parseSalary('面议'))).toBeNull();
  });
});

describe('学历与经验', () => {
  it('读出明确写了的学历要求', () => {
    expect(parseEducation('本科及以上学历').value).toBe('本科');
    expect(parseEducation('硕士研究生以上').value).toBe('硕士');
    expect(parseEducation('大专以上即可').value).toBe('大专');
    expect(parseEducation('学历不限').value).toBe('不限');
  });

  it('没写学历时是 unknown，不是「不限」', () => {
    const e = parseEducation('负责后端服务开发，熟悉 Go 与 MySQL');
    expect(e.value).toBeNull();
    expect(e.confidence).toBe('unknown');
  });

  it('source 指回 JD 原文', () => {
    const jd = '任职要求：\n1. 本科及以上学历，计算机相关专业';
    const e = parseEducation(jd);
    expect(e.confidence).toBe('explicit_jd');
    expect(jd.replace(/\s+/g, ' ')).toContain(e.source!.slice(0, 10));
  });

  it('学历可比较', () => {
    expect(degreeRank('硕士')).toBeGreaterThan(degreeRank('本科'));
    expect(degreeRank('本科')).toBeGreaterThan(degreeRank('大专'));
    expect(degreeRank(null)).toBe(0);
  });

  it('经验年限取下限', () => {
    expect(parseExperience('3-5年工作经验').value).toBe(3);
    expect(parseExperience('5年以上后端开发经验').value).toBe(5);
    expect(parseExperience('经验不限').value).toBe(0);
    expect(parseExperience('负责服务开发').confidence).toBe('unknown');
  });
});

describe('作息：国内 JD 大量回避这一项', () => {
  it('明确写了的读出来', () => {
    expect(parseSchedule('大小周，餐补交通补').value).toBe('大小周');
    expect(parseSchedule('单双休').value).toBe('大小周');
    expect(parseSchedule('周末双休，弹性打卡').value).toBe('双休');
    expect(parseSchedule('弹性工作时间').value).toBe('弹性');
  });

  it('没提就是 unknown —— 回避是信号，但不是「双休」的证据', () => {
    const s = parseSchedule('负责交易链路开发，参与大促保障');
    expect(s.value).toBeNull();
    expect(s.confidence).toBe('unknown');
  });
});

describe('外包：做成概率，不做布尔', () => {
  it('无信号时是 unknown，不是 0', () => {
    // 0 表示「确定不是外包」，unknown 表示「看不出来」，这是两件事
    const r = parseOutsourcing('负责电商后端开发', '杭州盈通网络科技有限公司');
    expect(r.likelihood).toBeNull();
    expect(r.signals).toEqual([]);
  });

  it('明写外包时概率高', () => {
    const r = parseOutsourcing('人力外派至甲方，驻场开发', '某某信息技术服务有限公司');
    expect(r.likelihood).toBeGreaterThan(0.7);
    expect(r.signals.length).toBeGreaterThanOrEqual(3);
  });

  it('单一弱信号不足以定性', () => {
    // 很多正经公司名字里也有「信息技术」—— 这正是不做布尔的原因
    const r = parseOutsourcing('负责内部系统开发', '北京某某信息技术服务有限公司');
    expect(r.likelihood).toBeLessThan(0.5);
    expect(r.likelihood).toBeGreaterThan(0);
  });

  it('每个信号都带原文，让人自己判断', () => {
    const r = parseOutsourcing('长期驻场银行项目', '甲公司');
    expect(r.signals.every((s) => s.source.length > 0)).toBe(true);
  });
});

describe('技术栈', () => {
  it('抽出 JD 里的技术词并归一化别名', () => {
    const s = parseTechStack('精通 Golang，熟悉 K8s、Postgres 与 RocketMQ');
    expect(s.value).toEqual(expect.arrayContaining(['go', 'kubernetes', 'postgresql', 'rocketmq']));
  });

  it('词边界正确 —— go 不该命中 django / algorithm', () => {
    const s = parseTechStack('熟悉 Django 框架，了解 algorithm 设计');
    expect(s.value ?? []).not.toContain('go');
    expect(s.value).toContain('django');
  });

  it('长词优先 —— mongodb 不该被拆成 go', () => {
    const s = parseTechStack('使用 MongoDB 存储');
    expect(s.value).toContain('mongodb');
    expect(s.value).not.toContain('go');
  });

  it('可以用自己账本里的 tag 扩展词表', () => {
    const s = parseTechStack('熟悉内部的 Tars 框架', ['Tars']);
    expect(s.value).toContain('tars');
  });

  it('一个技术词都没有时是 unknown', () => {
    expect(parseTechStack('负责团队管理与项目推进').confidence).toBe('unknown');
  });

  it('不收泛概念 —— 谁都会写「高并发」', () => {
    const s = parseTechStack('有高并发、微服务、分布式经验');
    expect(s.value).toBeNull();
  });

  it('英文日常词不该被当成技术命中', () => {
    // 真实事故：一个 HR 总监岗的 JD 里出现「as you go」，
    // core_stack 算成「要求 1 项、命中 1 项」= 满分，
    // 然后这个岗位带着 80 分排在真正想投的后端岗前面。
    // 这类假阳性比漏检危险得多，因为它是系统性的、而且看起来完全合理。
    for (const prose of [
      'We iterate as you go. We believe in partnership.',
      'A rust-proof process for swift decision making',
      'Partner with the Ruby team on go-to-market',
      'Spark curiosity and echo our values',
      // 真实事故 2：figma 的 GTM Systems Architect。
      // 词边界不排斥连字符，而 Familiarity with 又正好在意图词表里，
      // 两道检查同时失手 —— 一个 GTM 岗拿到 core_stack 满分。
      '· Familiarity with a SaaS Go-To-Market business model',
      'Experience with go-to-market strategy and no-go decisions',
    ]) {
      expect(parseTechStack(prose).value, prose).toBeNull();
    }
  });

  it('连字符复合词按后缀区分技术义', () => {
    // Go-based 是技术义，Go-To-Market 不是
    expect(parseTechStack('Go-based microservices with Redis').value).toContain('go');
    expect(parseTechStack('熟悉 Go-routines 与调度').value).toContain('go');
    expect(parseTechStack('drive our Go-To-Market motion').value).toBeNull();
  });

  it('意图词必须是「点名一项技术」的形式，不能是 JD 通用套话', () => {
    // experience / skills / knowledge 每份 JD 都有，收进来这道检查就恒真了
    expect(parseTechStack('You will need relevant experience. Let it go.').value).toBeNull();
    expect(parseTechStack('Strong communication skills; things move fast so go quickly').value).toBeNull();
    // 带介词的形式后面跟的几乎必然是具体技术
    expect(parseTechStack('Experience with Go in production').value).toContain('go');
    expect(parseTechStack('Familiarity with Rust').value).toContain('rust');
  });

  it('有上下文佐证时，同一个词就该命中', () => {
    // 旁边有确凿的技术词
    expect(parseTechStack('精通 Go，熟悉 Redis、MySQL').value).toContain('go');
    expect(parseTechStack('Proficient in Go and Kubernetes').value).toContain('go');
    // 或者附近有「经验 / experience」这类意图词
    expect(parseTechStack('5+ years of Go programming experience').value).toContain('go');
    expect(parseTechStack('熟悉 Rust 语言').value).toContain('rust');
  });
});

describe('整体解析与 coverage', () => {
  const JD = `高级后端开发工程师（交易方向）· 杭州

岗位职责：
1. 负责交易核心链路的架构设计与开发；
2. 主导订单、库存等核心服务的性能优化。

任职要求：
1. 本科及以上学历，5 年以上后端开发经验；
2. 精通 Go，熟悉 Redis、MySQL、Kafka；
3. 熟悉 Kubernetes、Helm 者优先。

福利：周末双休，弹性打卡。`;

  it('披露充分的 JD coverage 高', () => {
    const r = parseJob({ jdText: JD, companyName: '杭州盈通网络科技有限公司', salaryRaw: '40-60K·15薪' });
    expect(r.attrs.education.value).toBe('本科');
    expect(r.attrs.exp_years_min.value).toBe(5);
    expect(r.attrs.work_schedule.value).toBe('双休');
    expect(r.attrs.tech_stack.value).toEqual(expect.arrayContaining(['go', 'redis', 'kubernetes']));
    expect(r.salary.months).toBe(15);

    const c = coverage(r.attrs);
    expect(c.known).toBeGreaterThanOrEqual(4);
    expect(c.ratio).toBeGreaterThan(0.6);
  });

  it('披露少的 JD coverage 低，而不是被当成「都不限」', () => {
    const r = parseJob({ jdText: '招后端，有意者联系。', companyName: '某公司' });
    const c = coverage(r.attrs);
    expect(c.known).toBe(0);
    expect(c.ratio).toBe(0);
    expect(Object.values(r.attrs).every((a) => a.confidence === 'unknown')).toBe(true);
  });
});

describe('JD 引文：打分页上最多人读的一行字', () => {
  it('两边对齐到断句处，不从词中间切开', () => {
    const jd = '· Build and operate services running on AWS · Help design the platform';
    const s = parseTechStack(jd);
    const q = s.source!;
    // 必须仍然是 JD 的子串（归一化空白后）—— 证据校验靠的就是这个
    expect(jd.replace(/\s+/g, ' ')).toContain(q);
    // 不该以半个单词开头或结尾
    expect(q).not.toMatch(/^[a-z]{1,3}\s/i);
    expect(q.split(' ')[0]).not.toBe('ning');
  });

  it('中文 JD 对齐到标点', () => {
    const jd = '任职要求：本科及以上学历，5 年以上后端开发经验；精通 Go，熟悉 Redis。';
    const e = parseEducation(jd);
    expect(jd.replace(/\s+/g, ' ')).toContain(e.source!);
    expect(e.source).toContain('本科');
  });
});
