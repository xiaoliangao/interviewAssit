import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BadBackup,
  createBackup,
  openDb,
  putArtifact,
  restoreBackup,
  setClaimField,
  sha256File,
  stageFile,
  verifyBackup,
  type Db,
} from '../packages/core/src/index.js';
import { seedClaimFile, seedProfileFile } from './helpers.js';

/**
 * 备份与恢复（plan S0.1）。
 *
 * 这一组测的是备份唯一真正的用途：**在原始数据已经没了的那一天，
 * 它能不能把你放回原处。** 所以每条都做真实往返 —— 备份、恢复到一个
 * 空目录、再逐表逐文件对，而不是验「备份命令跑完没报错」。
 *
 * 另一半是安全：备份带得走数据，带不走凭据。恢复出来的系统必须知道
 * 自己没有授权，而不是以为自己有。
 */

let data: string;
let out: string;
let db: Db;

/**
 * 逐表导出整库内容。比「对几个计数」强：新加的表自动进对比范围。
 *
 * 先拷一份再读：openDb 会切 journal_mode、还会跑迁移，直接读备份等于
 * 改动备份本身，然后 verifyBackup 就该报文件对不上了（踩过一次）。
 */
function dumpAll(
  dbFile: string,
  opts: { skip?: Set<string>; root?: string } = {},
): Record<string, unknown[]> {
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'assit-dump-')), 'copy.sqlite');
  fs.copyFileSync(dbFile, copy);
  const d = openDb(copy);
  try {
    const tables = (d
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name: string }[]).map((r) => r.name);
    const out: Record<string, unknown[]> = {};
    for (const t of tables) {
      if (opts.skip?.has(t)) continue;
      const rows = d.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[];
      // 库里存着数据根的绝对路径（claims.source_path、file_ops.file…）。
      // 换成 <root> 再比：这样路径列仍然在对比范围内，只是比的是根之下的部分 ——
      // 恢复本来就该把根改掉，那不是差异。
      out[t] = opts.root
        ? rows.map((r) =>
            Object.fromEntries(
              Object.entries(r).map(([k, v]) => [
                k,
                typeof v === 'string' ? v.split(opts.root!).join('<root>') : v,
              ]),
            ),
          )
        : rows;
    }
    return out;
  } finally {
    d.close();
  }
}

/** 一棵目录树的 相对路径 → sha256。 */
function treeHashes(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) {
        out[r.split(path.sep).join('/')] = createHash('sha256')
          .update(fs.readFileSync(path.join(root, r)))
          .digest('hex');
      }
    }
  };
  walk('');
  return out;
}

/** 造一份有内容的数据库：事实、投递、题库、复习、会话、存档各来一点。 */
function seedEverything(): { resumeSha: string } {
  seedProfileFile(data);
  seedClaimFile(db, data);

  const resume = putArtifact(db, 'resume_pdf', 'resume.pdf', Buffer.from('%PDF-1.4 假的但字节是确定的'));
  const jd = putArtifact(db, 'jd', 'jd.txt', '招后端，要 Go 和 MySQL');

  db.prepare("INSERT INTO companies (id, canonical_name) VALUES ('co1','杭州盈通网络科技有限公司')").run();
  db.prepare(
    `INSERT INTO jobs (id, company_id, identity_key, title_norm, title_raw, city)
     VALUES ('j1','co1','k1','后端开发工程师','后端开发工程师','杭州')`,
  ).run();
  db.prepare(
    `INSERT INTO postings (id, job_id, platform, platform_job_id, jd_sha256)
     VALUES ('p1','j1','boss','b-1',?)`,
  ).run(jd.sha256);
  db.prepare(
    `INSERT INTO applications (id, posting_id, company_id, application_key, channel,
                               resume_sha256, jd_sha256, sent_at)
     VALUES ('a1','p1','co1','ak1','boss',?,?,'2026-09-01T10:00:00Z')`,
  ).run(resume.sha256, jd.sha256);

  db.prepare(
    `INSERT INTO questions (id, content, topic, source_type, source_ref, credibility)
     VALUES ('q1','讲一下 MySQL 的间隙锁','MySQL','real_interview','2026-09-01 某某科技一面','verified')`,
  ).run();
  db.prepare(
    `INSERT INTO reviews (question_id, ease_factor, interval_days, repetitions, next_review_at)
     VALUES ('q1', 2.5, 3, 2, '2026-09-20')`,
  ).run();

  db.prepare(
    `INSERT INTO interview_sessions (id, kind, label, started_at)
     VALUES ('s1','real','某某科技一面','2026-09-01T10:00:00Z')`,
  ).run();

  // 装出一副「配好了、也被授权过」的样子，好验恢复会不会把它们作废
  db.prepare(
    `INSERT INTO model_providers (id, kind, max_visibility, model, endpoint, credential_ref, is_available)
     VALUES ('api:deepseek','api','public','deepseek-chat','https://api.deepseek.com','assit/api:deepseek',1)`,
  ).run();
  db.prepare(
    `INSERT INTO platform_safety_state (platform, locked, hits, first_run_cleared_at)
     VALUES ('boss', 0, 0, '2026-09-01T10:00:00Z')`,
  ).run();
  db.prepare(
    `INSERT INTO platform_safety_state (platform, locked, hits, lock_reason)
     VALUES ('lagou', 1, 3, '出现验证码')`,
  ).run();

  return { resumeSha: resume.sha256 };
}

beforeEach(() => {
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-bk-data-'));
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-bk-out-'));
  process.env.ASSIT_DATA_DIR = data;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(out, { recursive: true, force: true });
});

describe('备份是一致快照，不是拷文件', () => {
  it('WAL 里还没落盘的写入也在备份里', async () => {
    // 这是不能直接拷 assit.sqlite 的原因：开着 WAL 时刚写进去的东西
    // 还在 -wal 里，单拷主文件会得到一个少了最近改动的库。
    // 刻意不 checkpoint，让数据只存在于 WAL 中。
    seedEverything();
    db.prepare("INSERT INTO questions (id, content, source_type, source_ref) VALUES ('q-wal','只在 WAL 里','manual','手录')").run();
    expect(fs.existsSync(path.join(data, 'assit.sqlite-wal'))).toBe(true);

    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });

    const snap = openDb(path.join(dest, 'assit.sqlite'));
    const row = snap.prepare("SELECT content FROM questions WHERE id='q-wal'").get() as { content: string };
    snap.close();
    expect(row.content).toBe('只在 WAL 里');
  });

  it('清单记下每个文件的 sha256 和表计数', async () => {
    seedEverything();
    const r = await createBackup(path.join(out, 'bk'), { db });

    expect(r.manifest.counts.claims).toBe(1);
    expect(r.manifest.counts.applications).toBe(1);
    expect(r.manifest.counts.questions).toBe(1);
    expect(r.manifest.counts.reviews).toBe(1);
    expect(r.manifest.counts.sessions).toBe(1);
    expect(r.manifest.counts.artifacts).toBe(2);
    expect(r.manifest.files['assit.sqlite']).toMatch(/^[0-9a-f]{64}$/);
    // 备份里的库是单个文件：留着 -wal 的话 sha256 说明不了全部内容，
    // 而且没法把这个库单独拷出去看
    expect(fs.existsSync(path.join(out, 'bk', 'assit.sqlite-wal'))).toBe(false);
    expect(fs.existsSync(path.join(out, 'bk', 'assit.sqlite-shm'))).toBe(false);
    expect(r.manifest.files['facts/profile.yaml']).toMatch(/^[0-9a-f]{64}$/);
    // 迁移版本要记下来：恢复到一个更旧的程序上，这是唯一能看出来的地方
    expect(r.manifest.schemaHead).toBeTruthy();
  });

  it('备份目录不能放在数据目录里面', async () => {
    // 不拦的话备份会把自己一层层拷进去
    await expect(createBackup(path.join(data, 'bk'), { db })).rejects.toThrow(BadBackup);
  });

  it('不往非空目录里备份', async () => {
    const dest = path.join(out, 'bk');
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, '别的东西.txt'), 'x');
    await expect(createBackup(dest, { db })).rejects.toThrow(/不是空目录/);
  });
});

describe('恢复到空目录后，内容和备份一致', () => {
  it('每张表、每个文件都对得上', async () => {
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });

    // 只跳过恢复会有意改动的那三张表，其余整库逐行比
    const skip = new Set(['model_providers', 'platform_safety_state', 'file_ops']);
    const before = dumpAll(path.join(dest, 'assit.sqlite'), { skip, root: data });
    const factsBefore = treeHashes(path.join(data, 'facts'));
    const artifactsBefore = treeHashes(path.join(data, 'artifacts'));

    const target = path.join(out, 'restored');
    const r = restoreBackup(dest, target);

    expect(r.movedAside).toBeNull();
    const after = dumpAll(path.join(target, 'assit.sqlite'), { skip, root: target });
    expect(after).toEqual(before);
    expect(treeHashes(path.join(target, 'facts'))).toEqual(factsBefore);
    expect(treeHashes(path.join(target, 'artifacts'))).toEqual(artifactsBefore);
  });

  it('投递指着的那份简历字节不变 —— 这是整个存档的意义', async () => {
    const { resumeSha } = seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const target = path.join(out, 'restored');
    restoreBackup(dest, target);

    const d = openDb(path.join(target, 'assit.sqlite'));
    const app = d.prepare("SELECT resume_sha256 FROM applications WHERE id='a1'").get() as { resume_sha256: string };
    d.close();
    expect(app.resume_sha256).toBe(resumeSha);

    // 按 hash 找回文件，重新算一遍 —— 对得上才叫「能还原当时发出去的那一份」
    const file = path.join(target, 'artifacts', resumeSha.slice(0, 2), resumeSha, 'resume.pdf');
    expect(fs.existsSync(file)).toBe(true);
    expect(createHash('sha256').update(fs.readFileSync(file)).digest('hex')).toBe(resumeSha);
  });
});

describe('拷坏的备份在动目标目录之前就被拦下', () => {
  it('少了一个文件：拒绝，并说清少了什么', async () => {
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    fs.rmSync(path.join(dest, 'facts', 'profile.yaml'));

    const v = verifyBackup(dest);
    expect(v.ok).toBe(false);
    expect(v.missing).toContain('facts/profile.yaml');

    const target = path.join(out, 'restored');
    expect(() => restoreBackup(dest, target)).toThrow(BadBackup);
    // 关键：目标目录一个字节都没写
    expect(fs.existsSync(target)).toBe(false);
  });

  it('内容被改过一个字节：拒绝', async () => {
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const f = path.join(dest, 'facts', 'profile.yaml');
    fs.writeFileSync(f, `${fs.readFileSync(f, 'utf8')}\n# 手改了一行\n`);

    const v = verifyBackup(dest);
    expect(v.ok).toBe(false);
    expect(v.corrupt).toContain('facts/profile.yaml');
    expect(() => restoreBackup(dest, path.join(out, 'restored'))).toThrow(/内容不一致/);
  });

  it('多出清单里没有的文件：报出来，但照样能恢复', async () => {
    // 一个 .DS_Store 不该让一份好备份变得恢复不了 ——
    // 恢复只拷清单里列着的文件，多出来的本来也进不去
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    fs.writeFileSync(path.join(dest, 'facts', '.DS_Store'), 'x');

    const v = verifyBackup(dest);
    expect(v.ok).toBe(true);
    expect(v.extra).toContain('facts/.DS_Store');

    const target = path.join(out, 'restored');
    restoreBackup(dest, target);
    expect(fs.existsSync(path.join(target, 'facts', '.DS_Store'))).toBe(false);
  });

  it('根本不是备份目录：说清它缺 manifest，而不是报一个路径错误', () => {
    expect(() => verifyBackup(out)).toThrow(/manifest\.json/);
  });

  it('清单版本不认识就不猜', async () => {
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const mf = path.join(dest, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(mf, 'utf8')) as Record<string, unknown>;
    m.format = 'assit-backup/99';
    fs.writeFileSync(mf, JSON.stringify(m));
    expect(() => verifyBackup(dest)).toThrow(/assit-backup\/1/);
  });
});

describe('恢复带得走数据，带不走授权', () => {
  it('模型接入点全部标为不可用 —— key 在密钥文件里，没跟过来', async () => {
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const target = path.join(out, 'restored');
    const r = restoreBackup(dest, target);

    const d = openDb(path.join(target, 'assit.sqlite'));
    const p = d.prepare("SELECT is_available, credential_ref FROM model_providers WHERE id='api:deepseek'")
      .get() as { is_available: number; credential_ref: string };
    d.close();
    expect(p.is_available).toBe(0);
    // 配置本身留着：重新填一次 key 就能用，不用从头配一遍
    expect(p.credential_ref).toBe('assit/api:deepseek');
    expect(r.invalidated.join(' ')).toMatch(/模型服务需要重新填写 Key/);
  });

  it('平台首轮放行退回未放行', async () => {
    // 放行是「我看过那一条，这个平台采得对」，是给那台机器那次的。
    // 跟着数据走的话，换一台机器一恢复就直接全速跑起来了。
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const target = path.join(out, 'restored');
    const r = restoreBackup(dest, target);

    const d = openDb(path.join(target, 'assit.sqlite'));
    const boss = d.prepare("SELECT first_run_cleared_at FROM platform_safety_state WHERE platform='boss'")
      .get() as { first_run_cleared_at: string | null };
    d.close();
    expect(boss.first_run_cleared_at).toBeNull();
    expect(r.invalidated.join(' ')).toMatch(/重新确认首次采集/);
  });

  it('风控锁原样保留 —— 恢复不是解锁的办法', async () => {
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const target = path.join(out, 'restored');
    restoreBackup(dest, target);

    const d = openDb(path.join(target, 'assit.sqlite'));
    const lagou = d.prepare("SELECT locked, lock_reason FROM platform_safety_state WHERE platform='lagou'")
      .get() as { locked: number; lock_reason: string };
    d.close();
    expect(lagou.locked).toBe(1);
    expect(lagou.lock_reason).toBe('出现验证码');
  });

  it('历史记录一条不动 —— 投递和面试是已经发生的事，不是许可', async () => {
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const target = path.join(out, 'restored');
    restoreBackup(dest, target);

    const d = openDb(path.join(target, 'assit.sqlite'));
    const app = d.prepare("SELECT confirmed_by_user, sent_at FROM applications WHERE id='a1'")
      .get() as { confirmed_by_user: number; sent_at: string };
    const sess = d.prepare("SELECT COUNT(*) c FROM interview_sessions").get() as { c: number };
    d.close();
    expect(app.confirmed_by_user).toBe(1);
    expect(app.sent_at).toBe('2026-09-01T10:00:00Z');
    expect(sess.c).toBe(1);
  });

  it('「已提交但没发布」的写入，恢复之后照样补得完', async () => {
    // 暂存文件的路径是源机器上的绝对路径。不改写的话这次写入就永远补不完 ——
    // 更糟的是源路径万一在这台机器上还存在，会从一个不相干的位置发布出去。
    // 提交的决议在库里已经产生了，恢复不该改变它的语义，只该把路径指对。
    seedEverything();
    const claimFile = path.join(data, 'facts', 'claims', 'c1.json');
    const beforeSha = sha256File(claimFile)!;
    const after = '{"id":"c1","verification_status":"已确认"}\n';
    const staged = stageFile(claimFile, after);
    const afterSha = sha256File(staged)!;
    db.prepare(
      `INSERT INTO file_ops (op_id, file, before_sha, after_sha, staged_path, status)
       VALUES ('op1', ?, ?, ?, ?, 'prepared')`,
    ).run(claimFile, beforeSha, afterSha, staged);

    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const target = path.join(out, 'restored');
    const r = restoreBackup(dest, target);

    const d = openDb(path.join(target, 'assit.sqlite'));
    const op = d.prepare("SELECT status FROM file_ops WHERE op_id='op1'").get() as { status: string };
    d.close();
    expect(op.status).toBe('completed');
    expect(fs.readFileSync(path.join(target, 'facts', 'claims', 'c1.json'), 'utf8')).toBe(after);
    expect(r.invalidated.join(' ')).toMatch(/文件写入/);
    // 源目录一个字节都没动
    expect(sha256File(claimFile)).toBe(beforeSha);
  });

  it('主张的真源文件路径改指到恢复后的位置', async () => {
    // source_path 是绝对路径。不改的话 setClaimField 会往源机器的位置写，
    // 而恢复的典型场景就是那个位置已经没了
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const target = path.join(out, 'restored');
    restoreBackup(dest, target);

    const d = openDb(path.join(target, 'assit.sqlite'));
    const c = d.prepare("SELECT source_path FROM claims WHERE id='c1'").get() as { source_path: string };
    d.close();
    expect(c.source_path).toBe(path.join(target, 'facts', 'claims', 'c1.json'));
    expect(fs.existsSync(c.source_path)).toBe(true);
  });
});

describe('恢复不删东西', () => {
  it('目标非空且没加 force：拒绝，并说清怎么继续', async () => {
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const target = path.join(out, 'restored');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, '本来就有的.txt'), '别删我');

    expect(() => restoreBackup(dest, target)).toThrow(/--force/);
    expect(fs.readFileSync(path.join(target, '本来就有的.txt'), 'utf8')).toBe('别删我');
  });

  it('加了 force：原目录整个挪开，不删', async () => {
    // 「恢复错了目录」必须可逆 —— 这个命令的使用场景本来就是人已经很慌的时候
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const target = path.join(out, 'restored');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, '本来就有的.txt'), '别删我');

    const r = restoreBackup(dest, target, { force: true });
    expect(r.movedAside).toBeTruthy();
    expect(fs.readFileSync(path.join(r.movedAside!, '本来就有的.txt'), 'utf8')).toBe('别删我');
    expect(fs.existsSync(path.join(target, 'assit.sqlite'))).toBe(true);
  });
});

describe('面试录音默认不进备份', () => {
  it('不带 --with-audio 时录音不在备份里，而且清单写明了为什么', async () => {
    // 录音默认 30 天自动删。悄悄放进备份等于废掉那条策略：
    // 你在第 30 天删了音频，第 5 天的备份里对方的声音还在。
    seedEverything();
    fs.mkdirSync(path.join(data, 'recordings'), { recursive: true });
    fs.writeFileSync(path.join(data, 'recordings', 'rec_1.wav'), 'RIFF假音频');

    const r = await createBackup(path.join(out, 'bk'), { db });
    expect(Object.keys(r.manifest.files).some((f) => f.startsWith('recordings/'))).toBe(false);
    expect(r.manifest.excluded.some((e) => e.what === 'recordings/' && e.why.includes('30 天'))).toBe(true);
  });

  it('明确要求时才带上', async () => {
    seedEverything();
    fs.mkdirSync(path.join(data, 'recordings'), { recursive: true });
    fs.writeFileSync(path.join(data, 'recordings', 'rec_1.wav'), 'RIFF假音频');

    const r = await createBackup(path.join(out, 'bk'), { db, withAudio: true });
    expect(r.manifest.files['recordings/rec_1.wav']).toBeTruthy();
    expect(r.manifest.excluded.some((e) => e.what === 'recordings/')).toBe(false);
  });

  it('克隆的仓库和生成的产物从不进备份', async () => {
    seedEverything();
    fs.mkdirSync(path.join(data, 'repos', 'org', 'name'), { recursive: true });
    fs.writeFileSync(path.join(data, 'repos', 'org', 'name', 'a.go'), 'package main');
    fs.mkdirSync(path.join(data, 'out'), { recursive: true });
    fs.writeFileSync(path.join(data, 'out', 'resume.pdf'), '%PDF');

    const r = await createBackup(path.join(out, 'bk'), { db });
    const keys = Object.keys(r.manifest.files);
    expect(keys.some((f) => f.startsWith('repos/'))).toBe(false);
    expect(keys.some((f) => f.startsWith('out/'))).toBe(false);
  });
});

describe('恢复之后事实库照常能改', () => {
  it('改一条主张，库、事件、文件三样仍然同生共死', async () => {
    // 恢复出来的是一套能继续用的数据，不是一个只读的档案。
    // source_path 存的是源机器上的绝对路径，这条跑通说明那件事被处理对了。
    seedEverything();
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    db.close();

    const target = path.join(out, 'restored');
    restoreBackup(dest, target);
    process.env.ASSIT_DATA_DIR = target;
    db = openDb();

    const c = db.prepare("SELECT source_path FROM claims WHERE id='c1'").get() as { source_path: string };
    expect(c.source_path.startsWith(target)).toBe(true);

    // 真正的验收：在恢复出来的数据上改一条主张，库、事件、文件三样都动了
    setClaimField(db, 'c1', 'verification_status', '待确认', { source: 'manual', note: '测试里直接改' });
    const row = db.prepare("SELECT verification_status FROM claims WHERE id='c1'").get() as { verification_status: string };
    expect(row.verification_status).toBe('待确认');
    expect(fs.readFileSync(c.source_path, 'utf8')).toContain('待确认');
    const ev = db.prepare("SELECT COUNT(*) c FROM claim_events WHERE claim_id='c1'").get() as { c: number };
    expect(ev.c).toBe(1);
  });
});
