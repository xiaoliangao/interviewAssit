import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  GuardViolation,
  assertRenderable,
  checkLevelOverreach,
  generateResume,
  inspect,
  loadFactsOrThrow,
  openDb,
  renderHtml,
  renderMetric,
  setClaimField,
  usableCertificates,
  type Db,
} from '@assit/core';
import { makeClaim, makeProfile, seedClaimFile, seedProfileFile } from './helpers.js';

/**
 * 渲染守门（plan §7.2）。
 *
 * DESIGN §13.7 声称诚实性防线「在代码层强制」。声称不算数 —— 这组测试是它的证明。
 * 这些断言如果开始失败，说明有人把闸门绕过去了，那才是这个项目真正的风险。
 */
describe('渲染守门：只有扛得住核实的内容能进最终 PDF', () => {
  it('「待确认」的主张不能进最终 PDF', () => {
    const claim = makeClaim({ verification_status: '待确认', last_verified: null });
    const bullets = [{ claimId: claim.id, section: '项目', text: '重构库存扣减链路' }];
    expect(() =>
      assertRenderable({ mode: 'final', claims: [claim], bullets }),
    ).toThrow(GuardViolation);

    // 草稿模式可以带着它出一版看看效果 —— 但草稿不该投出去
    expect(() => assertRenderable({ mode: 'draft', claims: [claim], bullets })).not.toThrow();
  });

  it('「已过期」的主张不能进最终 PDF', () => {
    const claim = makeClaim({ verification_status: '已过期', last_verified: '2024-01-01' });
    const bullets = [{ claimId: claim.id, section: '项目', text: '重构库存扣减链路' }];
    expect(() => assertRenderable({ mode: 'final', claims: [claim], bullets })).toThrow(
      GuardViolation,
    );
  });

  it('「不采用」的主张连草稿都进不去', () => {
    const claim = makeClaim({ verification_status: '不采用' });
    const bullets = [{ claimId: claim.id, section: '项目', text: 'x' }];
    for (const mode of ['draft', 'final'] as const) {
      expect(() => assertRenderable({ mode, claims: [claim], bullets })).toThrow(GuardViolation);
    }
  });

  it('责任等级是「参与」时，bullet 不许出现主导类用词', () => {
    const claim = makeClaim({ responsibility_level: '参与' });
    for (const bad of [
      '主导了库存扣减方案的设计',
      '负责整条交易链路的重构',
      'Owned the inventory deduction redesign',
      'Led a team of four engineers',
      '独立完成核心模块',
    ]) {
      const v = checkLevelOverreach(bad, claim);
      expect(v, `应当拦下：${bad}`).not.toBeNull();
      expect(v!.kind).toBe('level_overreach');
    }
  });

  it('等级相符的表述放行', () => {
    const claim = makeClaim({ responsibility_level: '参与' });
    for (const ok of [
      '参与库存扣减链路重构，实现幂等令牌校验部分',
      'Contributed to the inventory deduction redesign',
      '配合完成压测方案的执行',
    ]) {
      expect(checkLevelOverreach(ok, claim), `应当放行：${ok}`).toBeNull();
    }
  });

  it('越级用词在 draft 模式下同样是致命的', () => {
    // 状态问题可以留到最后修，但把「参与」说成「主导」是另一回事 ——
    // 那不是没准备好，是说了假话，草稿也不该有
    const claim = makeClaim({ responsibility_level: '参与' });
    const bullets = [{ claimId: claim.id, section: '项目', text: '主导了整体方案' }];
    expect(() => assertRenderable({ mode: 'draft', claims: [claim], bullets })).toThrow(
      GuardViolation,
    );
  });

  it('待补指标渲染成占位符，永不由模型填数字', () => {
    const text = renderMetric({ name: '超卖工单', before: null, after: null, unit: '单/月', status: '待补' });
    expect(text).toMatch(/__（需补充：超卖工单/);
    expect(text).not.toMatch(/\d+\s*单/);

    const confirmed = renderMetric({ name: 'P99', before: 820, after: 210, unit: 'ms', status: '已确认' });
    expect(confirmed).toBe('P99 820ms → 210ms');
  });

  it('带占位符的 bullet 不能进最终 PDF，但可以进草稿', () => {
    const claim = makeClaim();
    const bullets = [
      { claimId: claim.id, section: '项目', text: '超卖工单降至 __（需补充：超卖工单 / 单/月）__' },
    ];
    expect(() => assertRenderable({ mode: 'final', claims: [claim], bullets })).toThrow(
      GuardViolation,
    );
    expect(() => assertRenderable({ mode: 'draft', claims: [claim], bullets })).not.toThrow();
  });

  it('bullet 引用不存在的主张时拦下 —— 简历里不该有无出处的句子', () => {
    const claim = makeClaim();
    const bullets = [{ claimId: 'claim-does-not-exist', section: '项目', text: '干了件大事' }];
    expect(() => assertRenderable({ mode: 'final', claims: [claim], bullets })).toThrow(
      GuardViolation,
    );
  });

  it('过期证书被剔除，不是警告一下照样渲染', () => {
    const profile = makeProfile({
      fields: { 'name.zh': '张三', phone: '13800000000', email: 'a@b.com' },
      records: {
        certificate: [
          { name: '已过期证书', issued_at: '2021-01-01', expires_at: '2024-01-01' },
          { name: '有效证书', issued_at: '2025-01-01', expires_at: '2030-01-01' },
          { name: '无有效期证书', issued_at: '2020-01-01', expires_at: null },
        ],
      },
    });
    const now = new Date('2026-09-12');
    const usable = usableCertificates(profile, now);
    expect(usable.map((c) => c.name)).toEqual(['有效证书', '无有效期证书']);

    const html = renderHtml({ profile, bullets: [], now });
    expect(html).not.toContain('已过期证书');
    expect(html).toContain('有效证书');

    // 剔除的同时要说出来，否则你会以为它还在简历上
    const violations = inspect({ mode: 'final', claims: [], bullets: [], profile, now });
    expect(violations.some((v) => v.kind === 'expired_certificate')).toBe(true);
  });

  it('一次报出全部问题，而不是修一条跑一次', () => {
    const a = makeClaim({ id: 'claim-a', verification_status: '待确认', last_verified: null });
    const b = makeClaim({ id: 'claim-b', responsibility_level: '参与' });
    const violations = inspect({
      mode: 'final',
      claims: [a, b],
      bullets: [
        { claimId: 'claim-a', section: '项目', text: '做了一些事' },
        { claimId: 'claim-b', section: '项目', text: '主导了另一些事' },
      ],
    });
    expect(violations.length).toBeGreaterThanOrEqual(2);
    expect(new Set(violations.map((v) => v.kind))).toEqual(
      new Set(['unconfirmed_claim', 'level_overreach']),
    );
  });

  it('渲染出的 HTML 里占位符是显眼的，不是混在正文里', () => {
    const profile = makeProfile();
    const html = renderHtml({
      profile,
      bullets: [{ claimId: 'claim-test-001', section: '项目', text: '降低 __（需补充：延迟）__' }],
    });
    expect(html).toContain('class="placeholder"');
  });
});

/**
 * 被降级的主张必须说出来（2026-09-21 从 S1 出口验收里发现的）。
 *
 * 最终稿只收「已确认」，而这个过滤发生在**选取阶段** —— 于是被降级的那条
 * 压根进不了草稿，`assertRenderable` 也就没有东西可拦。结果是：你把一条事实
 * 改成待确认，重新生成，简历悄悄少一段经历，而三处清单
 * （violations / rewriteSkipped / droppedMetrics）一个字都不提它。
 *
 * 「这条没匹配上」和「这条被你自己降级了」是两个状态。让它们长一样，
 * 就是「未知冒充已知」的那种错（§0.2）。
 */
describe('渲染守门：没进最终稿的主张不许无声消失', () => {
  let dir: string;
  let db: Db;
  const JD = '负责订单状态机与交易链路稳定性，推动发布前回归改造为流量录制。熟悉 Go。';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-excl-'));
    process.env.ASSIT_DATA_DIR = dir;
    db = openDb();
    seedProfileFile(dir);
    seedClaimFile(db, dir, {
      id: 'claim-order-001', visibility: 'public', verification_status: '已确认',
      source_fact: '重构订单状态机，收敛 7 个服务的状态判断',
      candidate_wording: '重构订单状态机，收敛多服务状态判断',
    });
    seedClaimFile(db, dir, {
      id: 'claim-regr-002', visibility: 'public', verification_status: '已确认',
      source_fact: '把发布前回归改成可重放的流量录制',
      candidate_wording: '将发布前回归改造为流量录制回放',
    });
  });
  afterEach(() => {
    db.close();
    delete process.env.ASSIT_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const gen = (): ReturnType<typeof generateResume> =>
    generateResume(db, loadFactsOrThrow(), {
      jdText: JD, mode: 'final', rewrite: false, label: 't',
      pdf: async (_html, out) => { fs.writeFileSync(out, '%PDF-1.4 fixture'); return { ok: true, pdfPath: out }; },
    });

  it('两条都已确认时，没有人被排除', async () => {
    const r = await gen();
    expect(r.bullets).toHaveLength(2);
    expect(r.excludedClaims).toEqual([]);
  });

  it('降级一条之后，它从正文里消失，但出现在 excludedClaims 里', async () => {
    setClaimField(db, 'claim-order-001', 'verification_status', '待确认', { source: 'manual', note: '测试：制造一次状态变更' });
    const r = await gen();
    expect(r.bullets).toHaveLength(1);
    expect(r.excludedClaims.map((c) => c.claimId)).toEqual(['claim-order-001']);
    expect(r.excludedClaims[0]!.status).toBe('待确认');
    // 光有 id 不够 —— 界面上要能看出「少的是哪段经历」
    expect(r.excludedClaims[0]!.sourceFact).toContain('订单状态机');
  });

  it('「不采用」是你已经做过的决定，不算欠你一个判断，不进这张清单', async () => {
    setClaimField(db, 'claim-order-001', 'verification_status', '不采用', { source: 'manual', note: '测试：制造一次状态变更' });
    const r = await gen();
    expect(r.bullets).toHaveLength(1);
    expect(r.excludedClaims).toEqual([]);
  });

  it('全都降级时不能只说「事实库太薄」—— 那会让人跑去写新主张', async () => {
    for (const id of ['claim-order-001', 'claim-regr-002']) {
      setClaimField(db, id, 'verification_status', '待确认', { source: 'manual', note: '测试：制造一次状态变更' });
    }
    await expect(gen()).rejects.toThrow(/不是「已确认」/);
  });

  it('草稿模式本来就收待确认，不报排除', async () => {
    setClaimField(db, 'claim-order-001', 'verification_status', '待确认', { source: 'manual', note: '测试：制造一次状态变更' });
    const r = await generateResume(db, loadFactsOrThrow(), {
      jdText: JD, mode: 'draft', rewrite: false, label: 'd',
      pdf: async (_html, out) => { fs.writeFileSync(out, '%PDF-1.4 fixture'); return { ok: true, pdfPath: out }; },
    });
    expect(r.bullets).toHaveLength(2);
    expect(r.excludedClaims).toEqual([]);
  });
});
