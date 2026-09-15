import fs from 'node:fs';
import path from 'node:path';
import { Claim, Profile } from '@assit/contract';
import { recordApplication } from '@assit/core';
import type { Db, Provider, ProviderSpec, RecordInput, RecordedApplication } from '@assit/core';

export function makeClaim(over: Partial<Record<string, unknown>> = {}) {
  return Claim.parse({
    id: 'claim-test-001',
    source_fact: '重构订单服务的库存扣减逻辑',
    candidate_wording: '重构订单服务库存扣减链路，消除并发超卖',
    responsibility_level: '主导方案或交付',
    verification_status: '已确认',
    boundary: '方案与核心实现是我；压测由 QA 执行',
    visibility: 'private',
    last_verified: '2026-08-01',
    ...over,
  });
}

export function makeProfile(over: Record<string, unknown> = {}) {
  return Profile.parse({
    fields: { 'name.zh': '李工', phone: '13900001111', email: 'a@b.com' },
    records: {
      employment: [
        {
          company: '杭州盈通网络科技有限公司',
          title: '高级后端工程师',
          start_at: '2021-03',
          end_at: null,
          is_current: true,
        },
      ],
    },
    ...over,
  });
}

/** 假 provider：只用来验证路由决策，不发任何网络请求。 */
export function fakeProvider(spec: ProviderSpec, available = true): Provider {
  return {
    spec,
    isAvailable: () => available,
    async complete() {
      return { text: `[${spec.id}]` };
    },
  };
}

export function registryOf(...specs: (ProviderSpec & { available?: boolean })[]) {
  return new Map(specs.map((s) => [s.id, fakeProvider(s, s.available ?? true)]));
}

/**
 * 造一条带真源文件的主张。
 *
 * 直接 INSERT INTO claims 而不写文件的做法在 setClaimField 之后不再成立 ——
 * 那正是它要挡的：一条没有真源文件的主张，状态改了也存不住（DESIGN §11.4）。
 */
export function seedClaimFile(
  db: Db,
  dataDir: string,
  over: Record<string, unknown> = {},
): { id: string; file: string } {
  const c = {
    id: 'c1',
    source_fact: '主导库存扣减重构，超卖工单归零',
    candidate_wording: '重构订单服务库存扣减链路，消除并发超卖',
    responsibility_level: '主导方案或交付',
    verification_status: '已确认',
    boundary: '扣减与对账是我；压测由 QA 执行',
    visibility: 'private',
    last_verified: '2026-08-01',
    ...over,
  } as Record<string, unknown>;
  const dir = path.join(dataDir, 'facts', 'claims');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${String(c.id)}.json`);
  // 字段之间留空行：真实文件就是这个样子，而 setClaimField 的精确替换
  // 必须在这种排版下也只动一个字段。
  const body = Object.entries(c).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n\n');
  fs.writeFileSync(file, `{\n${body}\n}\n`, 'utf8');

  db.prepare(
    `INSERT INTO claims (id, source_fact, candidate_wording, responsibility_level,
                         verification_status, boundary, visibility, last_verified, source_path)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(
    c.id, c.source_fact, c.candidate_wording, c.responsibility_level,
    c.verification_status, c.boundary, c.visibility, c.last_verified, file,
  );
  return { id: String(c.id), file };
}

/** 一份能通过校验的最小档案。不用 scaffold —— 模板值本身就是校验错误。 */
export function seedProfileFile(dataDir: string): string {
  const dir = path.join(dataDir, 'facts');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'profile.yaml');
  fs.writeFileSync(
    file,
    [
      'fields:',
      '  name.zh: 李工',
      '  phone: "13900001111"',
      '  email: li@example.net',
      'records:',
      '  employment:',
      '    - company: 杭州盈通网络科技有限公司',
      '      title: 高级后端工程师',
      '      start_at: "2021-03"',
      '      end_at: null',
      '      is_current: true',
      '',
    ].join('\n'),
    'utf8',
  );
  return file;
}

/**
 * 记一次投递，带上测试用的授权凭据（plan S1.3）。
 *
 * `approval` 是必填的：`confirmedByUser` 落到库里那一列上有 `CHECK (= 1)`，
 * 所以它恒为 1，证明不了「真的有人批准过」。测试里统一从这里过，
 * 免得每个用例各写一遍样板。
 */
export function recordApp(
  db: Db,
  input: Omit<RecordInput, 'approval'>,
): RecordedApplication {
  return recordApplication(db, {
    ...input,
    approval: { actor: 'test', gesture: '测试里直接记一次投递' },
  });
}
