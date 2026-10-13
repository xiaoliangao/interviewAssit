import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, ucIngest, ucResume, type Db } from '@assit/core';
import { seedClaimFile, seedProfileFile } from './helpers.js';

let dir: string;
let db: Db;

/** 假的 PDF 渲染器：证明这一环是可替换的，而且测试里不会去拉系统 Chrome。 */
const calls: { html: string; out: string }[] = [];
const fakePdf = async (html: string, out: string): Promise<{ ok: boolean; pdfPath: string }> => {
  calls.push({ html, out });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, '%PDF-1.4 fake');
  return { ok: true, pdfPath: out };
};

const JD =
  '岗位职责：负责订单与库存扣减链路的设计与实现。\n' +
  '任职要求：熟练掌握 Go，熟悉 MySQL、Redis，有高并发经验。base 杭州。';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-res-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
  seedProfileFile(dir);
  seedClaimFile(db, dir, { id: 'claim-inv-001' });
  calls.length = 0;
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

function seedJob(): string {
  return ucIngest.pasteJob(db, {
    jdText: JD, company: '某某科技', title: '后端工程师', city: '杭州',
  }).jobId;
}

describe('按岗位生成简历', () => {
  it('用的是存档的那份 JD，不是现去线上取', async () => {
    const jobId = seedJob();
    const r = await ucResume.generateForJob(db, { jobId, mode: 'draft', pdf: fakePdf });
    expect(r.company).toBe('某某科技');
    expect(r.bullets.length).toBeGreaterThan(0);
    // 岗位会改 JD，而你要投的是你看到的这个岗位 —— 所以 jd_sha256 要记在这一版上
    expect(r.jdSha256).toHaveLength(64);
  });

  it('PDF 渲染器是传进去的，不会去找系统 Chrome', async () => {
    const jobId = seedJob();
    const r = await ucResume.generateForJob(db, { jobId, mode: 'draft', pdf: fakePdf });
    expect(calls).toHaveLength(1);
    expect(r.pdfPath).toBe(calls[0]!.out);
    expect(fs.readFileSync(r.pdfPath!, 'utf8')).toContain('%PDF');
    // 打包后的 .app 不该依赖用户装没装浏览器：这一环必须能换。
    // 断言的是骨架类名 —— 它是模板的对外契约（用户导入 CSS 认的就是这些名字），
    // 改名会悄悄弄坏所有导入的模板，所以值得钉住
    expect(calls[0]!.html).toContain('class="resume"');
    expect(calls[0]!.html).toContain('class="r-name"');
  });

  it('对照表和 HTML 都落盘了 —— 每条 bullet 要能指回一条主张', async () => {
    const jobId = seedJob();
    const r = await ucResume.generateForJob(db, { jobId, mode: 'draft', pdf: fakePdf });
    expect(fs.existsSync(r.htmlPath)).toBe(true);
    const mapping = fs.readFileSync(r.mappingPath, 'utf8');
    expect(mapping).toContain('claim-inv-001');
    expect(r.bullets[0]!.claimId).toBe('claim-inv-001');
  });

  it('要点只在文件里、库里没有（从没同步过）：照样生成，先把索引对齐再写 bullets', async () => {
    // 2026-10-13 在真实数据上：facts/claims/ 里有一条，claims 表 0 行 → 「FOREIGN KEY constraint failed」
    fs.writeFileSync(path.join(dir, 'facts', 'claims', 'claim-file-only.json'), JSON.stringify({
      id: 'claim-file-only', source_fact: '负责订单库存扣减链路的 Go 服务开发，用 Redis 做并发控制',
      responsibility_level: '负责模块', verification_status: '待确认', boundary: '库存扣减模块是我；上下游由同事配合',
      visibility: 'private',
    }, null, 2));
    expect(db.prepare("SELECT COUNT(*) n FROM claims WHERE id = 'claim-file-only'").get()).toEqual({ n: 0 });
    const r = await ucResume.generateForJob(db, { jobId: seedJob(), mode: 'draft', pdf: fakePdf });
    expect(r.bullets.map((b) => b.claimId)).toContain('claim-file-only');
    const rows = db.prepare('SELECT claim_id FROM resume_bullets WHERE resume_version_id = ?').all(r.resumeVersionId) as { claim_id: string }[];
    expect(rows.map((x) => x.claim_id)).toContain('claim-file-only');
  });

  it('落了一版 resume_versions，bullets 也写进去了', async () => {
    const jobId = seedJob();
    const r = await ucResume.generateForJob(db, { jobId, mode: 'draft', pdf: fakePdf });
    const v = ucResume.listVersions(db);
    expect(v[0]!.id).toBe(r.resumeVersionId);
    expect(v[0]!.bulletCount).toBe(r.bullets.length);
  });

  it('版本记着自己是给哪个岗位、用什么模式出的（plan S1.2）', async () => {
    // 不记的话，一个岗位下的几版就没法归到一起，而「采用哪一版」
    // 这件事本身是按岗位问的
    const jobId = seedJob();
    await ucResume.generateForJob(db, { jobId, mode: 'draft', pdf: fakePdf });
    const v = ucResume.listVersions(db)[0]!;
    expect(v.jobId).toBe(jobId);
    expect(v.mode).toBe('draft');
    expect(v.adoptedAt).toBeNull();
    // 草稿不能被采用：它带着还没确认的主张和【待补】占位符
    expect(() => ucResume.adoptVersion(db, v.id)).toThrow(ucResume.CannotAdopt);
  });

  it('岗位没有 JD 存档时报 NoArchivedJd，并说清楚为什么要紧', async () => {
    const jobId = seedJob();
    db.prepare('UPDATE postings SET jd_sha256 = NULL WHERE job_id = ?').run(jobId);
    await expect(ucResume.generateForJob(db, { jobId, pdf: fakePdf }))
      .rejects.toThrow(ucResume.NoArchivedJd);
  });

  it('既没给岗位也没给 JD 就拒绝 —— 简历是按 JD 选主张的', async () => {
    await expect(ucResume.generateForJob(db, { pdf: fakePdf })).rejects.toThrow(/请选择一个岗位/);
  });

  it('直接贴 JD 也能生成，不必先入库', async () => {
    const r = await ucResume.generateForJob(db, { jdText: JD, mode: 'draft', pdf: fakePdf });
    expect(r.jobId).toBeNull();
    expect(r.bullets.length).toBeGreaterThan(0);
  });
});
