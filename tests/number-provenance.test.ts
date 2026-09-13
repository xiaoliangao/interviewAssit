import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  claimNumberSources,
  generateResume,
  inspect,
  loadFactsOrThrow,
  numericTokens,
  openDb,
  unsupportedNumbers,
  type Db,
} from '@assit/core';
import { makeClaim, seedClaimFile, seedProfileFile } from './helpers.js';

/**
 * 数字溯源（code-review R01 的回归）。
 *
 * 改写模型最危险的产物不是编一个项目 —— 那一眼能看出来 ——
 * 而是给一条真实经历补一个看起来很合理的数字。
 */

describe('数值 token 的提取与归一', () => {
  it('阿拉伯数字、千分位、全角都认', () => {
    expect(numericTokens('QPS 从 1,200 涨到 12000')).toEqual(['1200', '12000']);
    expect(numericTokens('延迟 １２ ms')).toEqual(['12']);
  });

  it('「百分之八十」和「三倍」这类表量的中文数字要认', () => {
    expect(numericTokens('提升百分之八十')).toContain('80');
    expect(numericTokens('吞吐提升三倍')).toContain('3');
  });

  it('**「一些」「一起」不是数字** —— 误杀会把人挡在生成简历之外', () => {
    expect(numericTokens('做了一些事')).toEqual([]);
    expect(numericTokens('和另一位同事一起完成')).toEqual([]);
  });

  it('前导零归一，小数保留', () => {
    expect(numericTokens('版本 007 与 1.5')).toEqual(['7', '1.5']);
  });
});

describe('出处比对', () => {
  const claim = makeClaim({
    source_fact: '重构订单服务的库存扣减逻辑',
    metrics: [
      { name: 'P99 延迟', before: 820, after: 210, unit: 'ms', status: '已确认' },
      { name: '超卖工单', before: null, after: null, unit: '单/月', status: '待补' },
    ],
    interview_details: { verification: '压测 5k QPS 持续 10 分钟' },
  });

  it('材料里有的数字放行', () => {
    expect(unsupportedNumbers('P99 从 820ms 降到 210ms', claimNumberSources(claim))).toEqual([]);
    expect(unsupportedNumbers('压测 5k QPS', claimNumberSources(claim))).toEqual([]);
  });

  it('**凭空多出来的百分比被抓住**', () => {
    expect(unsupportedNumbers('延迟降低 80%', claimNumberSources(claim))).toEqual(['80']);
  });

  it('「待补」指标的数字不算出处 —— 那正是还没核实的那个数', () => {
    const pending = makeClaim({
      source_fact: '重构库存扣减',
      metrics: [{ name: '超卖工单', before: 37, after: 0, unit: '单/月', status: '待补' }],
    });
    expect(unsupportedNumbers('超卖工单从 37 降到 0', claimNumberSources(pending))).toContain('37');
  });

  it('跨主张借数字也不行', () => {
    const other = makeClaim({ id: 'claim-other', source_fact: '把构建时间从 12 分钟压到 3 分钟' });
    // B 项目的数字安到 A 项目头上，是最难被发现的一类假话
    expect(unsupportedNumbers('构建时间压到 3 分钟', claimNumberSources(claim))).toContain('3');
    expect(unsupportedNumbers('构建时间压到 3 分钟', claimNumberSources(other))).toEqual([]);
  });

  it('技术版本号不开白名单 —— 主张没提过 HTTP/2，简历上就不该有', () => {
    expect(unsupportedNumbers('迁移到 HTTP/2', claimNumberSources(claim))).toEqual(['2']);
    const mentioned = makeClaim({ source_fact: '把网关从 HTTP/1.1 迁到 HTTP/2' });
    expect(unsupportedNumbers('迁移到 HTTP/2', claimNumberSources(mentioned))).toEqual([]);
  });
});

describe('闸门本身', () => {
  it('inspect 在任何模式下都报出没出处的数字', () => {
    const c = makeClaim({ id: 'claim-x', source_fact: '重构库存扣减链路' });
    const v = inspect({
      mode: 'draft',
      claims: [c],
      bullets: [{ claimId: 'claim-x', section: '项目', text: '重构库存扣减链路，延迟降低 80%' }],
    });
    expect(v.map((x) => x.kind)).toContain('unsupported_number');
  });
});

describe('端到端：假模型编一个 80%，最终稿不许出去', () => {
  let dir: string;
  let db: Db;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-num-'));
    process.env.ASSIT_DATA_DIR = dir;
    db = openDb();
    seedProfileFile(dir);
    seedClaimFile(db, dir, { id: 'claim-audit', visibility: 'public' });
  });
  afterEach(() => {
    db.close();
    delete process.env.ASSIT_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const fakeModel = (text: string) => ({
    registry: new Map([['api:fake', {
      spec: { id: 'api:fake', kind: 'api' as const, max_visibility: 'public' as const, model: 'm' },
      isAvailable: () => true,
      complete: async () => ({ text }),
    }]]) as never,
    routes: { resume_rewrite: { provider: 'api:fake', fallback: [] } },
  });

  it('**编出来的数字不会进 PDF，改写整条回退**', async () => {
    let rendered = '';
    const r = await generateResume(db, loadFactsOrThrow(), {
      jdText: '负责订单库存服务，熟悉 Go',
      rewrite: true,
      mode: 'final',
      label: 'num-guard',
      model: fakeModel('重构订单服务库存扣减链路，延迟降低80%'),
      pdf: async (html, out) => {
        rendered = html;
        fs.writeFileSync(out, '%PDF-1.4 fixture');
        return { ok: true, pdfPath: out };
      },
    });
    expect(rendered).not.toContain('80%');
    expect(r.bullets[0]!.rewritten).toBe(false);
    expect(r.rewriteSkipped.map((x) => x.reason).join('')).toContain('没有出处的数字');
    expect(r.violations.filter((v) => v.kind === 'unsupported_number')).toHaveLength(0);
  });

  it('只改措辞、不动数字的改写照常通过', async () => {
    const r = await generateResume(db, loadFactsOrThrow(), {
      jdText: '负责订单库存服务，熟悉 Go',
      rewrite: true,
      mode: 'final',
      label: 'num-ok',
      model: fakeModel('重构订单库存扣减链路，消除大促并发下的超卖'),
      pdf: async (_h, out) => { fs.writeFileSync(out, '%PDF'); return { ok: true, pdfPath: out }; },
    });
    expect(r.bullets[0]!.rewritten).toBe(true);
    expect(r.rewriteSkipped).toHaveLength(0);
  });
});
