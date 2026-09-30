import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  insertTopLevelString,
  loadFactsOrThrow,
  openDb,
  syncFacts,
  ucClaims,
  type Db,
} from '@assit/core';
import { seedClaimFile, seedProfileFile } from './helpers.js';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-cwb-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

function fileOf(id: string): string {
  return path.join(dir, 'facts', 'claims', `${id}.json`);
}

describe('工作台读得出一条主张的全部决策依据', () => {
  it('待确认的排在前面 —— 那才是要你动手的', () => {
    seedClaimFile(db, dir, { id: 'claim-a-001', verification_status: '已确认' });
    seedClaimFile(db, dir, { id: 'claim-b-001', verification_status: '待确认' });
    expect(ucClaims.listClaims(db).map((c) => c.id)).toEqual(['claim-b-001', 'claim-a-001']);
  });

  it('复核清单里空的那几项明确标出来，不是悄悄不显示', () => {
    seedClaimFile(db, dir, { id: 'claim-a-001' });
    const c = ucClaims.listClaims(db)[0]!;
    expect(c.details.map((d) => d.key)).toEqual(['decision', 'difficulty', 'verification', 'result']);
    // 面试追问到这一层时，空着的那几项就是你要现编的地方
    expect(c.details.every((d) => d.value === null)).toBe(true);
  });

  it('统计里点出「四项全空」的条数', () => {
    seedClaimFile(db, dir, { id: 'claim-a-001' });
    expect(ucClaims.claimStats(db).noDetails).toBe(1);
  });
});

describe('确认与不采用', () => {
  it('确认会同时写库、写事件、写文件', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-a-001', verification_status: '待确认' });
    ucClaims.setStatus(db, id, '已确认', '核对过 commit 了');
    expect(JSON.parse(fs.readFileSync(fileOf(id), 'utf8')).verification_status).toBe('已确认');
    const c = ucClaims.listClaims(db)[0]!;
    expect(c.status).toBe('已确认');
    expect(c.events[0]!.note).toContain('核对过 commit');
  });

  it('没写理由也能改，但账本里会留一句默认的', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-a-001', verification_status: '待确认' });
    ucClaims.setStatus(db, id, '不采用');
    expect(ucClaims.listClaims(db)[0]!.events[0]!.note).toContain('不采用');
  });

  it('不认识的状态直接拒绝', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-a-001' });
    expect(() => ucClaims.setStatus(db, id, '大概确认' as never)).toThrow(/状态只能是/);
  });

  it('改完再 sync，改动不会被冲掉', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-a-001', verification_status: '待确认' });
    ucClaims.setStatus(db, id, '已确认', 'ok');
    syncFacts(db, loadFactsOrThrow());
    expect(ucClaims.listClaims(db)[0]!.status).toBe('已确认');
  });
});

describe('改措辞', () => {
  it('写回文件，而且只动这一个字段', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-a-001' });
    const before = JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
    ucClaims.setWording(db, id, '重构库存扣减链路，消除大促并发下的超卖');
    const after = JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
    expect(after.candidate_wording).toContain('消除大促并发下的超卖');
    expect(after.responsibility_level).toBe(before.responsibility_level);
    expect(after.boundary).toBe(before.boundary);
  });

  it('文件里原本没有这个字段时，插一条进去而不是报错', () => {
    const { id, file } = seedClaimFile(db, dir, { id: 'claim-a-001' });
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete doc.candidate_wording;
    fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8');
    db.prepare('UPDATE claims SET candidate_wording = NULL WHERE id = ?').run(id);

    ucClaims.setWording(db, id, '新写的一句');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).candidate_wording).toBe('新写的一句');
  });

  it('空措辞被拒绝 —— 不想用这条该改状态，不是清空它', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-a-001' });
    expect(() => ucClaims.setWording(db, id, '   ')).toThrow(/不采用/);
  });

  it('插入顶层字段：空对象和非空对象都处理得了', () => {
    expect(JSON.parse(insertTopLevelString('{}', 'a', 'b')!)).toEqual({ a: 'b' });
    const out = insertTopLevelString('{\n  "x": "1"\n}\n', 'a', 'b')!;
    expect(JSON.parse(out)).toEqual({ a: 'b', x: '1' });
  });
});

describe('撤销', () => {
  it('撤销一条状态变更，值回去了，两条事件都在', () => {
    const { id } = seedClaimFile(db, dir, { id: 'claim-a-001', verification_status: '待确认' });
    ucClaims.setStatus(db, id, '不采用', '看起来太虚');
    const ev = ucClaims.listClaims(db)[0]!.events[0]!;
    ucClaims.undo(db, ev.id, '复核后还是要用');
    const c = ucClaims.listClaims(db)[0]!;
    expect(c.status).toBe('待确认');
    expect(c.events).toHaveLength(2);
    expect(c.events[0]!.note).toContain('复核后还是要用');
  });
});

describe('责任等级在这一层只有一条改法', () => {
  it('工作台里改责任等级的函数只有 setLevel，而且它要理由', () => {
    // 这条断言守的是一条设计边界，不是实现细节。2026-09-30 之前它断言的是
    // 「这一层没有改责任等级的函数」—— 那时责任等级由训练自动改。现在反过来：
    // 训练只改准备度，账本由人改，所以要有一条人工修订的路；守的是它只有一条、
    // 并且空理由改不了（一个不要理由的口子会让这一栏退化成随手调的标签）。
    const api = Object.keys(ucClaims);
    expect(api).toContain('setStatus');
    expect(api).toContain('setWording');
    expect(api.filter((k) => /level|responsib/i.test(k))).toEqual(['setLevel']);
    expect(() => ucClaims.setLevel(db, 'claim-any-001', '参与', '')).toThrow(/写清楚为什么改/);
  });
});
