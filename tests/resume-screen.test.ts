import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NothingToScreen,
  openDb,
  putArtifact,
  screenResume,
  screensFor,
  type Db,
} from '../packages/core/src/index.js';
import { seedClaimFile, seedProfileFile } from './helpers.js';

/**
 * 简历初筛（resume/screen.ts）。
 *
 * 这是打分的第二个维度，和 job_scores 问的不是同一件事：
 *
 *   job_scores     「我该不该投」—— JD × 我的 rubric 参数
 *   resume_screens 「他们会不会给我面试机会」—— 这一版简历 × 这份 JD
 *
 * 一个岗位可以对你适配度 90 分，而你投过去的那版简历在初筛眼里只有 55 ——
 * 两个数字都对。合成一个分数之后，你就再也分不清「这个岗不适合我」
 * 和「我这份简历没讲清楚」。
 */

let dir: string;
let db: Db;

const JD = `招聘高级后端开发工程师。
岗位要求：
1. 精通 Go，熟悉 MySQL 与 Redis
2. 熟悉 Kubernetes 或 Docker 之一
3. 有大规模分布式系统经验者优先`;

function seedVersion(id: string, bullets: string[], jdText = JD): string {
  const jd = putArtifact(db, 'jd', 'jd.md', jdText);
  db.prepare(
    `INSERT INTO resume_versions (id, label, format, jd_sha256, rendered_sha256, mode)
     VALUES (?,?,'pdf',?,'sha','final')`,
  ).run(id, `${id} 标签`, jd.sha256);
  bullets.forEach((text, i) => {
    db.prepare(
      `INSERT INTO resume_bullets (id, resume_version_id, claim_id, section, text, sort_order)
       VALUES (?,?,'claim-proj-001','项目经历',?,?)`,
    ).run(`b-${id}-${i}`, id, text, i);
  });
  return id;
}

/** 假模型：一次网络都不打 */
function modelSaying(text: string) {
  const spec = { id: 'local:fake', kind: 'local' as const, max_visibility: 'nda' as const, model: 'm' };
  return {
    registry: new Map([['local:fake', { spec, isAvailable: () => true, async complete() { return { text }; } }]]),
    routes: { resume_rewrite: { provider: 'local:fake', fallback: [] } },
    availability: () => true,
  };
}

/** 一个模型都没有的环境 */
const noModel = {
  registry: new Map(),
  routes: { resume_rewrite: { provider: 'nope', fallback: [] } },
  availability: () => false,
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-screen-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
  seedClaimFile(db, dir, { id: 'claim-proj-001' });
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('确定性部分：能数的自己数', () => {
  it('JD 的必需项命中了几个、哪几个一个字没提', async () => {
    // 「一个字都没提」是初筛最致命的 —— 筛简历的人不会替你推断
    seedVersion('v1', ['用 Go 重构订单服务的库存扣减链路，超卖工单归零']);
    const r = await screenResume(db, { resumeVersionId: 'v1', skeletonOnly: true });

    expect(r.trace.hit_must).toContain('go');
    expect(r.trace.missing_must).toContain('mysql');
    expect(r.trace.missing_must).toContain('redis');
    expect(r.trace.components.must_coverage.detail).toContain('命中 1');
  });

  it('任选其一那一组会一个就算满足', async () => {
    seedVersion('v1', ['用 Go 和 MySQL、Redis 做订单系统，部署在 Kubernetes 上']);
    const r = await screenResume(db, { resumeVersionId: 'v1', skeletonOnly: true });
    expect(r.trace.hit_any_of.length).toBeGreaterThan(0);
    expect(r.trace.components.any_of_coverage.score).toBe(20);
  });

  it('带数字的成果会被数出来', async () => {
    // 初筛扫一眼简历，先看见的就是数字
    seedVersion('v1', [
      '用 Go 重构库存扣减，超卖工单从每周 12 单降到 0',
      'MySQL 慢查询优化，P99 从 800ms 降到 60ms',
      'Redis 缓存改造',
    ]);
    const r = await screenResume(db, { resumeVersionId: 'v1', skeletonOnly: true });
    expect(r.trace.components.quantified.detail).toContain('3 条要点里 2 条带数字');
    expect(r.trace.components.quantified.score).toBe(20);
  });

  it('全都命中的简历分明显高于全都没命中的', async () => {
    seedVersion('good', [
      '用 Go 重构订单库存扣减，超卖从每周 12 单降到 0',
      'MySQL 分库分表，P99 从 800ms 降到 60ms',
      'Redis 缓存与 Kubernetes 部署，节点数减少 40%',
    ]);
    seedVersion('bad', ['负责过一些后端相关的工作', '参与了团队的日常开发']);

    const good = await screenResume(db, { resumeVersionId: 'good', skeletonOnly: true });
    const bad = await screenResume(db, { resumeVersionId: 'bad', skeletonOnly: true });
    expect(good.score).toBeGreaterThan(bad.score + 30);
  });

  it('JD 没写死技术要求时，这一项不倒扣', async () => {
    // 没写要求不是简历的错。按 0 分算等于对信息披露少的 JD 加负分
    seedVersion('v1', ['做过一些事情，效率提升 30%'], '招人，有意者联系。');
    const r = await screenResume(db, { resumeVersionId: 'v1', skeletonOnly: true });
    expect(r.trace.components.must_coverage.score).toBe(50);
    expect(r.trace.components.must_coverage.detail).toContain('不扣分');
  });
});

describe('模型那一层只出点评，不出分数', () => {
  it('追问指回具体的要点序号', async () => {
    seedVersion('v1', ['用 Go 重构库存扣减，超卖归零', 'MySQL 优化']);
    const r = await screenResume(db, {
      resumeVersionId: 'v1',
      model: modelSaying(
        [
          'PROBE 1 | 超卖归零是怎么验证的，压测还是线上观察',
          'SKIM | 第 2 条太抽象，看不出你做了什么',
          'NOTE | 技术栈对得上，但第二条要重写',
        ].join('\n'),
      ) as never,
    });
    expect(r.trace.impression?.probes[0]?.bullet).toBe(1);
    expect(r.trace.impression?.skimmed).toContain('太抽象');
    expect(r.trace.impression?.note).toBeTruthy();
  });

  it('指向不存在的要点序号会被丢掉 —— 那说明它没在读这份简历', async () => {
    seedVersion('v1', ['只有一条要点']);
    const r = await screenResume(db, {
      resumeVersionId: 'v1',
      model: modelSaying('PROBE 1 | 正常的\nPROBE 9 | 指向第九条，但一共只有一条') as never,
    });
    expect(r.trace.impression?.probes.length).toBe(1);
  });

  it('模型改不动分数', async () => {
    // 分数由确定性部分算出来，模型碰不到
    seedVersion('v1', ['用 Go 做的事，耗时降低 50%']);
    const withModel = await screenResume(db, {
      resumeVersionId: 'v1',
      model: modelSaying('NOTE | 我觉得这份简历有 99 分') as never,
    });
    const skeleton = await screenResume(db, { resumeVersionId: 'v1', skeletonOnly: true });
    expect(withModel.score).toBe(skeleton.score);
  });

  it('一个模型都没有时，分数照样出得来', async () => {
    // 确定性部分本来就够用，不该因为拿不到一段点评就让整次初筛失败
    seedVersion('v1', ['用 Go 做的事，耗时降低 50%']);
    const r = await screenResume(db, { resumeVersionId: 'v1', model: noModel as never });
    expect(r.score).toBeGreaterThan(0);
    expect(r.trace.impression).toBeNull();
  });
});

describe('存下来能回看，而且只追加不覆盖', () => {
  it('同样的输入命中缓存，不重复调模型', async () => {
    seedVersion('v1', ['用 Go 做的事，耗时降低 50%']);
    const a = await screenResume(db, { resumeVersionId: 'v1', skeletonOnly: true });
    const b = await screenResume(db, { resumeVersionId: 'v1', skeletonOnly: true });
    expect(b.cached).toBe(true);
    expect(b.id).toBe(a.id);
  });

  it('简历要点变了就是另一次初筛，旧的那条留着', async () => {
    // 已经投出去的那次投递背后的初筛结论要留得住（同 R03）
    seedVersion('v1', ['用 Go 做的事']);
    const first = await screenResume(db, { resumeVersionId: 'v1', skeletonOnly: true });

    db.prepare("UPDATE resume_bullets SET text = '用 Go 和 MySQL 做的事，耗时降低 50%' WHERE resume_version_id = 'v1'").run();
    const second = await screenResume(db, { resumeVersionId: 'v1', skeletonOnly: true });

    expect(second.id).not.toBe(first.id);
    expect(second.score).toBeGreaterThan(first.score);
    expect(screensFor(db, 'v1').length).toBe(2);
  });
});

describe('说不清的输入直接拒绝', () => {
  it('没有 JD 的版本做不了初筛', async () => {
    // 初筛问的是「这份简历投这个岗合不合适」，没有岗位就没有这个问题
    db.prepare(
      "INSERT INTO resume_versions (id, label, format, rendered_sha256, mode) VALUES ('v1','没针对谁','pdf','sha','final')",
    ).run();
    db.prepare(
      "INSERT INTO resume_bullets (id, resume_version_id, claim_id, section, text, sort_order) VALUES ('b1','v1','claim-proj-001','项目经历','一条',0)",
    ).run();
    await expect(screenResume(db, { resumeVersionId: 'v1' })).rejects.toThrow(NothingToScreen);
  });

  it('一条要点都没有的版本做不了初筛', async () => {
    const jd = putArtifact(db, 'jd', 'jd.md', JD);
    db.prepare(
      "INSERT INTO resume_versions (id, label, format, jd_sha256, rendered_sha256, mode) VALUES ('v1','空的','pdf',?,'sha','final')",
    ).run(jd.sha256);
    await expect(screenResume(db, { resumeVersionId: 'v1' })).rejects.toThrow(/一条要点都没有/);
  });
});

describe('初筛分不影响任何事实', () => {
  it('跑完之后主张的责任等级一个字没动', async () => {
    // 一个模型的印象不该改变一条经历的责任等级，只有真实面试的结果能
    seedVersion('v1', ['做过一些事']);
    const before = db.prepare("SELECT * FROM claims WHERE id='claim-proj-001'").get();
    await screenResume(db, {
      resumeVersionId: 'v1',
      model: modelSaying('NOTE | 这条听起来很水') as never,
    });
    expect(db.prepare("SELECT * FROM claims WHERE id='claim-proj-001'").get()).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) c FROM claim_events').get()).toEqual({ c: 0 });
  });

  it('也不写进岗位分数表', async () => {
    seedVersion('v1', ['做过一些事']);
    await screenResume(db, { resumeVersionId: 'v1', skeletonOnly: true });
    expect(db.prepare('SELECT COUNT(*) c FROM job_scores').get()).toEqual({ c: 0 });
  });
});
