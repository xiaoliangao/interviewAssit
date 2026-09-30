import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bossCopy,
  countChars,
  loadFactsOrThrow,
  openDb,
  paths,
  scaffold,
  type BossCopy,
  type Db,
} from '@assit/core';
import { seedClaimFile, seedProfileFile } from './helpers.js';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-boss-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 用模板 rubric，只换掉技术栈那一行 */
function rubricWithStack(stack: string[]) {
  scaffold(false, ['rubric']);
  const file = path.join(paths.rubricDir, 'v1.yaml');
  const text = fs.readFileSync(file, 'utf8').replace(/^ {2}stack: \[.*\]$/m, `  stack: [${stack.join(', ')}]`);
  fs.writeFileSync(file, text);
}

const claim = (id: string, over: Record<string, unknown> = {}) =>
  seedClaimFile(db, dir, { id, visibility: 'public', ...over });

const allText = (r: BossCopy) => r.fields.map((f) => f.text).join('\n');
const advantage = (r: BossCopy) => r.fields.find((f) => f.key === 'advantage')!;
const projects = (r: BossCopy) => r.fields.filter((f) => f.key === 'project');

/** 一句 n 个字、互不相同的叙述：每条都能在正文里被认出来 */
const longWording = (tag: string, n: number) => `${tag}${'实现数据同步链路与重试补偿机制'.repeat(12)}`.slice(0, n);

describe('BOSS 在线文案：字数是页面上数出来的上限', () => {
  it('个人优势 ≤ 200、每个项目 ≤ 500，塞不下的记进 dropped 且正文里确实没有', () => {
    // 同一个仓库六条，每条 110 字：一组 500 塞不下六条，个人优势 200 只塞得下一条
    const tags = ['甲', '乙', '丙', '丁', '戊', '己'];
    tags.forEach((t, i) =>
      claim(`claim-big-${i}`, {
        source_fact: longWording(t, 110),
        candidate_wording: longWording(t, 110),
        responsibility_level: '负责模块',
        code_evidence: { repo: 'someone/sync-engine', visibility: 'public' },
      }),
    );
    const r = bossCopy(db, loadFactsOrThrow());

    const adv = advantage(r);
    expect(adv.chars).toBeLessThanOrEqual(200);
    expect(adv.dropped.length).toBeGreaterThan(0);

    const ps = projects(r);
    expect(ps).toHaveLength(1);
    expect(ps[0]!.title).toBe('项目：sync-engine');
    // 字面量 500，不是 r.limits.projectMax —— 常量被改大时这条要红
    for (const p of ps) expect(p.chars).toBeLessThanOrEqual(500);
    expect(ps[0]!.dropped.length).toBeGreaterThan(0);

    for (const f of r.fields) {
      expect(f.over).toBe(false);
      for (const id of f.dropped) {
        const i = Number(id.split('-').pop());
        expect(f.text).not.toContain(longWording(tags[i]!, 110));
      }
    }
    // 从相关性最低的丢：同为「负责模块」时按 id 排，丢的是排在后面的
    expect(ps[0]!.claimIds[0]).toBe('claim-big-0');
    expect(ps[0]!.dropped).toContain('claim-big-5');
  });

  it('上限可以覆盖（测试用），覆盖之后照新上限塞', () => {
    ['a', 'b', 'c'].forEach((t) =>
      claim(`claim-s-${t}`, { source_fact: `短句${t}`, candidate_wording: `做了一件事情${t}` }),
    );
    const r = bossCopy(db, loadFactsOrThrow(), { limits: { advantageMax: 12 } });
    expect(advantage(r).chars).toBeLessThanOrEqual(12);
    expect(advantage(r).dropped.length).toBeGreaterThan(0);
  });

  it('按 code point 数：一个汉字算 1，扩展区的字（UTF-16 占两格）也算 1', () => {
    // 不用任何 rubric：个人优势就是这一句加一个句号
    const wording = '𠮷'.repeat(10) + '汉'.repeat(140);
    expect(wording.length).toBe(160); // UTF-16 单元
    expect(countChars(wording)).toBe(150);
    claim('claim-cjk', { source_fact: wording, candidate_wording: wording, responsibility_level: '负责模块' });
    const adv = advantage(bossCopy(db, loadFactsOrThrow()));
    expect(adv.chars).toBe(151);
    expect(adv.short).toBe(false);
  });

  it('不足 100 字标 short，但照样给出来 —— 短不是错，是提醒', () => {
    claim('claim-one', { candidate_wording: '重构订单服务库存扣减链路' });
    const adv = advantage(bossCopy(db, loadFactsOrThrow()));
    expect(adv.short).toBe(true);
    expect(adv.min).toBe(100);
    expect(adv.text).toContain('重构订单服务库存扣减链路');
  });
});

describe('BOSS 在线文案：闸门只有一处', () => {
  it('「参与」级主张写着「主导」→ 整条剔除，任何一段都不含「主导」', () => {
    claim('claim-ok', { candidate_wording: '实现订单服务的幂等令牌', responsibility_level: '负责模块' });
    claim('claim-over', {
      source_fact: '参与支付网关改造',
      candidate_wording: '主导支付网关改造',
      responsibility_level: '参与',
    });
    const r = bossCopy(db, loadFactsOrThrow());
    const ex = r.excluded.find((e) => e.claimId === 'claim-over');
    expect(ex).toBeDefined();
    expect(ex!.reason).toContain('主导');
    expect(allText(r)).not.toContain('主导');
    expect(r.fields.flatMap((f) => f.claimIds)).not.toContain('claim-over');
    expect(allText(r)).toContain('幂等令牌');
  });

  // 工单原想测「wording 里写了 80% 而 metrics 为空 → 剔除」。按现在的闸门做不到：
  // claimNumberSources 把 candidate_wording 本身算作出处（最终 PDF 同一口径），
  // 而这里的正文全部取自 wording / source_fact / 已确认指标，数字恒有出处。
  // 闸门里仍然把 unsupported_number 列为剔除理由 —— 以后接上改写就用得上 ——
  // 但真正可测的「数字不该出去」是下面这条：没核实的数不进文案
  it('待补指标的数字不进文案，占位符也不进 —— 这一份是直接给 HR 看的', () => {
    claim('claim-metric', {
      candidate_wording: '重构库存扣减链路',
      responsibility_level: '负责模块',
      metrics: [
        { name: '超卖工单', before: 37, after: 0, unit: '单/月', status: '待补' },
        { name: 'P99', before: 820, after: 210, unit: 'ms', status: '已确认' },
      ],
    });
    const r = bossCopy(db, loadFactsOrThrow());
    const text = allText(r);
    expect(text).not.toContain('37');
    expect(text).not.toContain('需补充');
    // 已确认的指标跟着项目描述走
    expect(projects(r)[0]!.text).toContain('820ms → 210ms');
    // 个人优势是概述，不带指标括号
    expect(advantage(r).text).not.toContain('820');
  });

  it('边界还是待填模板的主张不进 —— 那等于默认整块都是你的', () => {
    claim('claim-todo', {
      candidate_wording: '搭建日志采集流水线',
      responsibility_level: '负责模块',
      boundary: '【请写清哪部分是你做的】',
    });
    const r = bossCopy(db, loadFactsOrThrow());
    expect(r.excluded.map((e) => e.claimId)).toContain('claim-todo');
    expect(allText(r)).not.toContain('日志采集');
  });

  it('「待确认」进 excluded 并说出状态；「不采用」哪儿都不出现', () => {
    claim('claim-ok', { candidate_wording: '实现订单服务的幂等令牌', responsibility_level: '负责模块' });
    claim('claim-pending', { candidate_wording: '搭建实验室集群', verification_status: '待确认' });
    claim('claim-dropped', { candidate_wording: '维护内部报表脚本', verification_status: '不采用' });
    const r = bossCopy(db, loadFactsOrThrow());

    const pending = r.excluded.find((e) => e.claimId === 'claim-pending');
    expect(pending?.reason).toContain('待确认');
    expect(r.excluded.map((e) => e.claimId)).not.toContain('claim-dropped');
    expect(r.fields.flatMap((f) => [...f.claimIds, ...f.dropped])).not.toContain('claim-dropped');
    expect(allText(r)).not.toContain('报表脚本');
    expect(allText(r)).not.toContain('实验室集群');
  });

  it('一条已确认的都没有时不抛：空 fields + 全部 excluded，界面据此说「先去核实」', () => {
    claim('claim-p1', { verification_status: '待确认' });
    claim('claim-p2', { verification_status: '已过期' });
    const r = bossCopy(db, loadFactsOrThrow());
    expect(r.fields).toEqual([]);
    expect(r.excluded.map((e) => e.claimId).sort()).toEqual(['claim-p1', 'claim-p2']);
    expect(r.excluded.find((e) => e.claimId === 'claim-p2')!.reason).toContain('已过期');
  });
});

describe('BOSS 在线文案：关键词', () => {
  const JD = '岗位要求：熟悉 Go 与 Redis，了解 Kafka、etcd 者优先；有 Go 高并发经验。';

  it('有 JD：use 只从你有证据的词里取；JD 独有的进 skip，而且不写进任何一段', () => {
    rubricWithStack(['go', 'redis', 'mysql']);
    claim('claim-kv', {
      source_fact: '用 Go 写了一个 KV 存储',
      candidate_wording: '用 Go 实现基于 Raft 的 KV 存储',
      responsibility_level: '项目负责人',
      tags: ['Go', 'Raft'],
    });
    const r = bossCopy(db, loadFactsOrThrow(), { jdText: JD });

    const proven = new Set(['go', 'redis', 'mysql', 'raft', 'kv']);
    for (const w of r.keywords.use) expect(proven.has(w), w).toBe(true);
    expect(r.keywords.use[0]).toBe('go'); // 按 JD 词频
    expect(r.keywords.skip).toEqual(expect.arrayContaining(['kafka', 'etcd']));

    const text = allText(r).toLowerCase();
    expect(text).not.toContain('kafka');
    expect(text).not.toContain('etcd');
    // 技术栈只保留 JD 提到的（mysql 没提），大小写照主张原文印
    expect(advantage(r).text.startsWith('熟悉 Go、Redis；')).toBe(true);
    expect(advantage(r).text).not.toContain('mysql');
  });

  it('没 JD：use 就是技术栈，skip 为空，技术栈全列', () => {
    rubricWithStack(['go', 'redis']);
    claim('claim-kv', { candidate_wording: '用 Go 实现 KV 存储', responsibility_level: '项目负责人' });
    const r = bossCopy(db, loadFactsOrThrow());
    expect(r.keywords).toEqual({ use: ['go', 'redis'], skip: [] });
    expect(r.jobId).toBeNull();
    expect(advantage(r).text.startsWith('熟悉 Go、redis；')).toBe(true);
  });

  it('JD 只改排序，不改选哪些：和 JD 毫无交集的主张照样在', () => {
    claim('claim-a-go', { candidate_wording: '用 Go 写了限流中间件', responsibility_level: '参与' });
    claim('claim-b-ui', { candidate_wording: '做了后台管理界面的表格组件', responsibility_level: '项目负责人' });
    const noJd = bossCopy(db, loadFactsOrThrow());
    const withJd = bossCopy(db, loadFactsOrThrow(), { jdText: '熟悉 Go 语言，写过中间件' });

    const ids = (r: BossCopy) => r.fields.flatMap((f) => [...f.claimIds, ...f.dropped]).sort();
    expect(ids(withJd)).toEqual(ids(noJd));
    // 没 JD 按责任等级；有 JD 按相关性
    expect(advantage(noJd).claimIds[0]).toBe('claim-b-ui');
    expect(advantage(withJd).claimIds[0]).toBe('claim-a-go');
  });
});
