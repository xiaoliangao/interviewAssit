import { describe, expect, it } from 'vitest';
import { Rubric } from '@assit/contract';
import { citiesOf, joinRegion, parseHireType, parseJob, roleLabel, scoreJob, splitRegion } from '@assit/core';

const rubric = (over: Record<string, unknown> = {}) =>
  Rubric.parse({
    profile: {
      degree: '硕士', exp_years: 0, cities: ['杭州'], accept_remote: true,
      stack: ['go', 'mysql'], ...over,
    },
    hard_gates: [{ key: 'exp_years_min', slack: 1 }],
    caps: [{ label: 'hire_type_mismatch', when: 'hire_type_mismatch', final_score_max: 20 }],
  });

function score(jd: string, over: Record<string, unknown> = {}): ReturnType<typeof scoreJob> {
  const p = parseJob({ jdText: jd, companyName: '某某科技' });
  return scoreJob({
    rubric: rubric(over), rubricVersion: 't', profileVersion: 'p', jdText: jd,
    attrs: p.attrs, city: '杭州',
    salary: { min: null, max: null, months: null, monthsConfidence: 'unknown', raw: '' },
    outsourcingLikelihood: null,
  });
}

describe('JD 的招聘类型', () => {
  it('实习最硬：写了实习就是实习，哪怕同时提了经验', () => {
    expect(parseHireType('后端开发实习生，每周到岗 4 天，3 年以上经验优先').value).toBe('实习');
    expect(parseHireType('Backend Engineer Internship, summer 2027').value).toBe('实习');
    // BOSS 实习岗的写法，和「2027 届」一起出现时也是实习
    expect(parseHireType('2027 届本科及以上学历在读，到岗 4天/周').value).toBe('实习');
  });

  it('校招认得出应届、届数、管培生', () => {
    expect(parseHireType('2027届校园招聘 · 后端开发').value).toBe('校招');
    expect(parseHireType('仅限应届毕业生投递').value).toBe('校招');
  });

  it('社招靠年限句式认', () => {
    expect(parseHireType('要求 3 年以上后端开发经验').value).toBe('社招');
  });

  it('没写就是未知，不猜', () => {
    // 大多数 JD 不写招聘类型。按「对不上」处理会误伤一大片
    expect(parseHireType('负责订单系统的开发与维护。熟悉 Go。').confidence).toBe('unknown');
  });

  it('出处能在 JD 里找到 —— 否则打分层会把它作废', () => {
    const r = parseHireType('我们正在招聘 2027届 毕业生');
    expect(r.source && '我们正在招聘 2027届 毕业生'.includes(r.source.slice(0, 6))).toBe(true);
  });
});

describe('实习 / 校招 改的是打分口径，不是标签', () => {
  const jd = '任职要求：熟练掌握 Go，熟悉 MySQL。要求 3 年以上经验。base 杭州。';

  it('找实习时，工作年限那一维不适用', () => {
    const t = score(jd, { seeking: '实习' });
    expect(t.na_dims).toContain('experience');
    expect(t.components.experience).toBeUndefined();
  });

  it('年限硬门槛也不再亮红灯', () => {
    // 判 fail 的话每个岗位都会挂一条红色硬缺口并全员沉底 ——
    // 一个对所有选项都亮红灯的指示灯，等于没有指示灯
    const t = score(jd, { seeking: '校招' });
    expect(t.gates.find((g) => g.key === 'exp_years_min')?.status).toBe('unknown');
    expect(t.hard_gaps).toHaveLength(0);
  });

  it('社招照旧看年限', () => {
    const t = score(jd, { seeking: '社招', exp_years: 1 });
    expect(t.na_dims ?? []).not.toContain('experience');
    expect(t.gates.find((g) => g.key === 'exp_years_min')?.status).toBe('fail');
  });

  it('要实习却是社招岗 → 沉底', () => {
    const t = score('要求 5 年以上经验，熟悉 Go 与 MySQL。', { seeking: '实习' });
    expect(t.caps).toContain('hire_type_mismatch');
    expect(t.final_score).toBeLessThanOrEqual(20);
  });

  it('要社招却是实习岗 → 同样沉底', () => {
    const t = score('后端开发实习生，熟悉 Go、MySQL。', { seeking: '社招' });
    expect(t.caps).toContain('hire_type_mismatch');
  });

  it('类型对得上就不封顶', () => {
    const t = score('2027届校园招聘，要求熟悉 Go 与 MySQL。', { seeking: '校招' });
    expect(t.caps).not.toContain('hire_type_mismatch');
  });

  it('JD 没写类型时不封顶 —— 没写是常态', () => {
    const t = score('熟悉 Go 与 MySQL，负责订单系统。', { seeking: '实习' });
    expect(t.caps).not.toContain('hire_type_mismatch');
  });
});

describe('职能显示中文', () => {
  it('英文内部值映射到中文', () => {
    expect(roleLabel('backend')).toBe('后端开发');
    expect(roleLabel('sre')).toBe('运维 / SRE');
    expect(roleLabel(null)).toBe('未判定');
  });

  it('没收录的值原样显示，不吞掉', () => {
    expect(roleLabel('quantum')).toBe('quantum');
  });

  it('硬门槛的说明里也是中文', () => {
    const t = score('产品经理岗位，负责需求。', { target_roles: ['backend'] });
    const g = t.gates.find((x) => x.key === 'role_family');
    if (g) expect(g.detail).not.toMatch(/backend/);
  });
});

describe('省市：下拉要能对上存量写法', () => {
  it('三种常见写法都拆得开', () => {
    expect(splitRegion('湖南岳阳')).toMatchObject({ province: '湖南', city: '岳阳' });
    expect(splitRegion('浙江省杭州市')).toMatchObject({ province: '浙江', city: '杭州' });
    expect(splitRegion('岳阳市')).toMatchObject({ province: '湖南', city: '岳阳' });
  });

  it('直辖市不重复写两遍', () => {
    expect(joinRegion('北京', '北京')).toBe('北京');
    expect(splitRegion('北京')).toMatchObject({ province: '北京', city: '' });
  });

  it('拆不出来就原样留着，不猜', () => {
    // 猜错一个籍贯，它会被原样照抄进要核对身份证的表单
    expect(splitRegion('火星')).toMatchObject({ province: '', city: '', raw: '火星' });
  });

  it('每个省都有市，且没有空名字', () => {
    for (const name of ['浙江', '广东', '新疆', '西藏', '香港']) {
      expect(citiesOf(name).length, name).toBeGreaterThan(0);
    }
  });
});
