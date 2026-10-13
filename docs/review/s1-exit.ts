/**
 * S1 出口验收：可信桌面投递流程。
 *
 *     pnpm exec tsx docs/review/s1-exit.ts
 *
 * plan.md §S1 的出口条款写的是一条剧本：
 *
 * > 确认事实 → 指定 JD → 审阅最终 PDF → 模拟人工投递记录 → 查看冻结快照 → 重启 → 恢复。
 * > 冻结验收要求引用闭包完整：断网且当前 JD/claim 已修改后，旧档案、证据版本、
 * > 评分输入、实际文案和 PDF 仍可读取，**只有 hash 没有内容不算通过**。
 *
 * 这个脚本就是那条剧本。关键在最后半句 —— 所以每一项都断言**读回的是内容**
 * （PDF 字节、JD 原文、bullet 文案），不是「数据库里还留着一个 sha256」。
 *
 * 为什么必须先改再读：冻结是个时间性不变量，只有在源头已经变了之后回头看，
 * 才能区分「真冻住了」和「每次都去读当前值，恰好还没人改过」。
 *
 * 全程不联网：不调模型（`rewrite: false`），PDF 走本机 Chrome 的 headless 打印，
 * 岗位是手工粘贴的合成 JD。数据落在临时目录，退出时清掉。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Rubric } from '@assit/contract';
import {
  openDb, ingestPosting, pastedPosting, scoreAllJobs, reparseJobs,
  generateResume, loadFactsOrThrow, setClaimField, recordApplication,
  pipeline, applicationSnapshot, provenance, adoptVersion, versionBullets,
  createBackup, restoreBackup, findChrome, ucClaims,
} from '@assit/core';
import { seedProfileFile } from '../../tests/helpers.js';

type Check = { step: string; what: string; ok: boolean; detail: string };
const checks: Check[] = [];
const check = (step: string, what: string, ok: boolean, detail: unknown = ''): void => {
  checks.push({ step, what, ok, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
};

const previousDataDir = process.env.ASSIT_DATA_DIR;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-s1-exit-'));
const dataDir = path.join(root, 'data');
const backupDir = path.join(root, 'backup');
const restoreDir = path.join(root, 'restored');
fs.mkdirSync(dataDir, { recursive: true });
process.env.ASSIT_DATA_DIR = dataDir;

let db = openDb();

try {
  if (!findChrome()) {
    // 说清楚而不是假装跑过了。S1.7 另有一条「无系统 Chrome 也能出 PDF」，
    // 那是别的验收项，不在这条剧本里
    throw new Error('本机找不到 Chrome/Edge，这条剧本要出真 PDF。装一个或设 CHROME_PATH。');
  }

  // ── ① 确认事实 ────────────────────────────────────────────────────────
  // 走界面那条路：添加（一律待确认）→ 确认。2026-10-13 之前这里用测试夹具直接写好
  // 「已确认 + 核实日期 + 个人贡献」的文件 —— 界面里没有新建要点的入口、确认不写核实日期，
  // 这条剧本一项都看不见
  seedProfileFile(dataDir);
  const c1 = ucClaims.createClaim(db, {
    sourceFact: '重构订单状态机，把散在 7 个服务里的状态判断收进单一真源',
    wording: '重构订单状态机，将 7 个服务的状态判断收敛至单一真源',
    level: '主导方案或交付',
    boundary: '状态机与迁移是我；压测由 QA 执行',
    section: '杭州盈通网络科技有限公司',
    visibility: 'public',
  });
  const c2 = ucClaims.createClaim(db, {
    sourceFact: '把发布前回归从人工点检改成可重放的流量录制',
    wording: '将发布前回归改造为可重放的流量录制',
    level: '参与',
    boundary: '录制回放框架是我；用例筛选由测试同学定',
    visibility: 'public',
  });
  const created = ucClaims.listClaims(db);
  check('①确认事实', '新添加的经历要点是待确认', created.every((c) => c.status === '待确认'), created.map((c) => c.status));
  for (const c of [c1, c2]) ucClaims.setStatus(db, c.id, '已确认', 'S1 出口：核对过');
  const facts = loadFactsOrThrow();
  check('①确认事实', '两条确认过的经历要点进了事实库（校验通过）', facts.claims.length >= 2, `${facts.claims.length} 条`);
  check('①确认事实', '确认时写了核实日期',
    facts.claims.every((c) => c.verification_status === '已确认' && Boolean(c.last_verified)),
    facts.claims.map((c) => c.last_verified));

  // ── ② 指定 JD ─────────────────────────────────────────────────────────
  // JD 要和上面两条主张有 token 交集，否则 selectClaims 一条都挑不出来
  // （那是正确行为 —— 事实库太薄就该说「没有主张匹配」，不该硬凑）
  const ORIGINAL_JD = [
    '岗位职责：',
    '1. 负责订单状态机与交易链路的稳定性建设，收敛分散在多个服务里的状态判断；',
    '2. 推动发布前回归从人工点检改造为可重放的流量录制；',
    '任职要求：熟悉 Go，有分布式服务治理经验。',
    '这句是原始 JD 的指纹：ORIGINAL-JD-MARKER。',
  ].join('\n');
  const posting = {
    ...pastedPosting({
      jdText: ORIGINAL_JD, company: 'S1 出口验收示例', title: '后端工程师',
      city: '杭州', url: 'https://jobs.example.com/s1-exit',
    }),
    platform: 'boss' as const,
    platform_job_id: 's1-exit-job',
  };
  const job = ingestPosting(db, posting);
  const rubric = {
    rubric: Rubric.parse({ profile: { stack: ['go'] }, weights: { core_stack: 100 } }),
    version: 's1-exit-v1',
    file: '(fixture)',
  };
  const scoreAtApply = scoreAllJobs(db, rubric, { profileVersion: 's1-exit-profile' })[0]!.trace.final_score;
  check('②指定JD', '岗位入库并打出分数', typeof scoreAtApply === 'number', `final_score=${scoreAtApply}`);

  // ── ③ 审阅最终 PDF ────────────────────────────────────────────────────
  // rewrite: false —— 不调模型。这条剧本要验的是冻结，不是改写
  const gen = await generateResume(db, facts, {
    jdText: ORIGINAL_JD, jobId: job.jobId, mode: 'final', rewrite: false,
    label: 'S1 出口', template: 'classic',
  });
  check('③最终PDF', '闸门没有拦下（最终稿可生成）', gen.violations.length === 0, gen.violations);
  check('③最终PDF', 'PDF 真的出来了', Boolean(gen.pdfPath && fs.existsSync(gen.pdfPath)), gen.pdfError ?? gen.pdfPath ?? '（无）');
  const pdfBytes = gen.pdfPath ? fs.readFileSync(gen.pdfPath) : Buffer.alloc(0);
  check('③最终PDF', '产物是真 PDF（%PDF- 开头）', pdfBytes.subarray(0, 5).toString() === '%PDF-', `${pdfBytes.length} 字节`);

  adoptVersion(db, gen.resumeVersionId);
  const bulletsAtApply = versionBullets(db, gen.resumeVersionId).map((b) => b.text);
  check('③最终PDF', '这一版有正文，且每条指回 claim',
    bulletsAtApply.length > 0 && versionBullets(db, gen.resumeVersionId).every((b) => Boolean(b.claimId)),
    `${bulletsAtApply.length} 条`);

  // ── ④ 模拟人工投递记录 ────────────────────────────────────────────────
  const app = recordApplication(db, {
    postingId: job.postingId,
    channel: 'form',
    resumePdf: pdfBytes,
    resumeVersionId: gen.resumeVersionId,
    confirmedByUser: true,
    approval: { actor: 's1-exit.ts', gesture: 'fixture', note: 'S1 出口验收，非真实投递' },
  });
  check('④记录投递', '留下了授权记录（CHECK confirmed=1 本身不算）', Boolean(app.approvalId), app.approvalId);

  // ── ⑤ 查看冻结快照（改之前） ──────────────────────────────────────────
  const before = applicationSnapshot(db, app.id);
  check('⑤快照', 'JD 原文读得回来', before.jd?.includes('ORIGINAL-JD-MARKER') === true, `${before.jd?.length ?? 0} 字`);
  check('⑤快照', 'PDF 字节读得回来', (before.resume?.length ?? 0) === pdfBytes.length, `${before.resume?.length ?? 0} 字节`);

  // ── ⑥ 改掉 JD 和 claim ────────────────────────────────────────────────
  // 冻结只有在源头变过之后回头看才验得出来
  ingestPosting(db, { ...posting, jd_text: '岗位职责已整体改写，现在要求 Java。CHANGED-JD-MARKER。' });
  reparseJobs(db, { jobId: job.jobId });
  const scoreAfter = scoreAllJobs(db, rubric, { profileVersion: 's1-exit-profile', force: true })[0]!.trace.final_score;
  setClaimField(db, c1.id, 'verification_status', '待确认', { source: 'manual', note: 'S1 出口：制造一次事实变更' });
  check('⑥改源头', 'JD 和分数确实变了', scoreAfter !== scoreAtApply, `${scoreAtApply} → ${scoreAfter}`);
  check('⑥改源头', 'claim 状态确实变了',
    (db.prepare('SELECT verification_status s FROM claims WHERE id = ?').get(c1.id) as { s: string }).s === '待确认');

  // 顺带看一眼：一条主张被降级成待确认之后，新的最终稿会怎么处理它。
  //
  // 这里不能直接断言「闸门拦下」—— `selectClaims` 会先把非「已确认」的滤掉，
  // 所以它压根进不了草稿，闸门没有东西可拦。真正该问的是：
  // **它消失这件事，用户看得见吗。**
  let regenBullets = -1;
  let mentioned = false;
  let threw = '';
  try {
    const again = await generateResume(db, loadFactsOrThrow(), {
      jdText: ORIGINAL_JD, jobId: job.jobId, mode: 'final', rewrite: false, label: '降级之后',
      // 这一步只看「那条主张去哪了」，不看 PDF 长什么样 —— 给个桩渲染器。
      // 真 PDF 只在步骤 ③ 出一次：每拉起一次 headless Chrome，
      // 你的程序坞里就多蹦一下，而这个探针不需要它
      pdf: async (_html, out) => { fs.writeFileSync(out, '%PDF-1.4 probe'); return { ok: true, pdfPath: out }; },
    });
    regenBullets = again.bullets.length;
    mentioned = JSON.stringify([
      again.violations, again.rewriteSkipped, again.droppedMetrics, again.excludedClaims,
    ]).includes(c1.id);
  } catch (e) { threw = e instanceof Error ? e.message : String(e); }
  check('⑥改源头', '降级那条确实没再进简历',
    threw !== '' || regenBullets < bulletsAtApply.length,
    threw || `${bulletsAtApply.length} 条 → ${regenBullets} 条`);
  check('⑥改源头', '它的消失是**说出来**的，不是静默的',
    threw !== '' || mentioned, threw || (mentioned ? '有提示' : `没有任何一处提到 ${c1.id}`));

  // ── ⑦ 重启 ────────────────────────────────────────────────────────────
  db.close();
  db = openDb();

  const after = applicationSnapshot(db, app.id);
  const row = pipeline(db).find((a) => a.id === app.id)!;
  const bulletsAfter = versionBullets(db, gen.resumeVersionId).map((b) => b.text);
  const prov = provenance(db, app.id);

  check('⑦重启后', '旧 JD 仍是**原文**，不是改后的',
    after.jd?.includes('ORIGINAL-JD-MARKER') === true && !after.jd?.includes('CHANGED-JD-MARKER'),
    after.jd?.slice(0, 40));
  check('⑦重启后', '旧 PDF 仍读得回**字节**，不只是 hash',
    (after.resume?.length ?? 0) === pdfBytes.length && after.resume?.subarray(0, 5).toString() === '%PDF-',
    `${after.resume?.length ?? 0} 字节`);
  check('⑦重启后', '投递当时的分数没被重算改写', row.finalScore === scoreAtApply, `${row.finalScore}（当时 ${scoreAtApply}）`);
  check('⑦重启后', '这一版的正文**文案**原样还在',
    JSON.stringify(bulletsAfter) === JSON.stringify(bulletsAtApply), `${bulletsAfter.length} 条`);
  check('⑦重启后', '授权与实际发出的材料对得上', prov.materialsMatch === true, prov.mismatch);

  // ── ⑧ 备份 → 恢复到另一个目录 → 再验一遍 ──────────────────────────────
  const made = await createBackup(backupDir, { db });
  check('⑧备份', '备份写出来了', made.fileCount > 0, `${made.fileCount} 个文件 / ${made.bytes} 字节`);

  fs.mkdirSync(restoreDir, { recursive: true });
  const restored = restoreBackup(backupDir, restoreDir);
  check('⑧恢复', '恢复完成，并逐条说明作废了哪些授权', Array.isArray(restored.invalidated),
    `作废 ${restored.invalidated.length} 条`);

  db.close();
  process.env.ASSIT_DATA_DIR = restoreDir;
  db = openDb();
  const rs = applicationSnapshot(db, app.id);
  check('⑧恢复后', 'JD 原文仍在', rs.jd?.includes('ORIGINAL-JD-MARKER') === true, `${rs.jd?.length ?? 0} 字`);
  check('⑧恢复后', 'PDF 字节仍在', (rs.resume?.length ?? 0) === pdfBytes.length, `${rs.resume?.length ?? 0} 字节`);
  check('⑧恢复后', '正文文案仍在',
    JSON.stringify(versionBullets(db, gen.resumeVersionId).map((b) => b.text)) === JSON.stringify(bulletsAtApply));
} catch (e) {
  check('异常', '剧本跑完', false, e instanceof Error ? e.message : String(e));
} finally {
  try { db.close(); } catch { /* 已经关了 */ }
  if (previousDataDir === undefined) delete process.env.ASSIT_DATA_DIR;
  else process.env.ASSIT_DATA_DIR = previousDataDir;
  fs.rmSync(root, { recursive: true, force: true });
}

const pad = (s: string, n: number): string => s + ' '.repeat(Math.max(0, n - [...s].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 2 : 1), 0)));
console.log('\nS1 出口验收 · 可信桌面投递流程\n');
for (const c of checks) {
  console.log(`  ${c.ok ? '✓' : '✗'}  ${pad(c.step, 12)}${pad(c.what, 46)}${c.detail}`);
}
const failed = checks.filter((c) => !c.ok);
console.log(`\n  ${checks.length - failed.length}/${checks.length} 通过`);
if (failed.length > 0) {
  console.log('  未通过：' + failed.map((f) => `${f.step} ${f.what}`).join('；'));
  process.exit(1);
}
console.log('  S1 出口条款满足：冻结闭包读回的是内容，不是 hash。\n');
