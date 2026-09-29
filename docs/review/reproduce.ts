/**
 * 2026-09-13 code review reproductions. Run: pnpm exec tsx docs/review/reproduce.ts
 * Isolated synthetic data only; no network, model service, real PDF renderer or user data.
 * `observed: true` means the reviewed defect is reproducible, NOT that a guard passed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Rubric } from '@assit/contract';
import {
  openDb, ingestPosting, pastedPosting, scoreAllJobs, reparseJobs, queryJobs,
  recordApplication, pipeline, ucApply, generateResume, loadFactsOrThrow,
  setClaimField, scanRepo, applyEventProposals, proposeEvents,
  startSession, addTurn, recordAnswer, sessionTurns, buildWriteup, proposableModules,
} from '@assit/core';
import { seedClaimFile, seedProfileFile } from '../../tests/helpers.js';

const previousDataDir = process.env.ASSIT_DATA_DIR;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhilv-review-'));
process.env.ASSIT_DATA_DIR = dir;
const db = openDb();
const findings: Record<string, unknown>[] = [];
const report = (id: string, observed: boolean, detail: unknown) => findings.push({ id, observed, detail });
try {
  seedProfileFile(dir);
  const claim = seedClaimFile(db, dir, { id: 'claim-audit', visibility: 'public' });
  const facts = loadFactsOrThrow();
  const generated = await generateResume(db, facts, {
    jdText: '负责订单库存服务，熟悉 Go', rewrite: true, mode: 'final', label: 'audit',
    model: {
      registry: new Map([['api:audit', {
        spec: { id: 'api:audit', kind: 'api' as const, max_visibility: 'public' as const, model: 'fake' },
        isAvailable: () => true,
        complete: async () => ({ text: '重构订单服务库存扣减链路，延迟降低80%' }),
      }]]),
      routes: { resume_rewrite: { provider: 'api:audit', fallback: [] } },
    },
    pdf: async (html, out) => {
      fs.writeFileSync(out, '%PDF-1.4 synthetic fixture');
      report('R01', html.includes('80%'), { renderedUnsupportedMetric: '80%' });
      return { ok: true, pdfPath: out };
    },
  });
  // 这个探针原本只看 `violations`，而修复走的是另一条路：被拒的改写记进
  // `rewriteSkipped`，`violations` 只管「这份能不能渲染」。于是它一直报 true，
  // 看着像 R01 没修好，其实是探针测错了字段。
  //
  // 真正要防的是「模型塞了个没依据的数字，被悄悄丢掉、哪儿都没记」——
  // 数字没进 PDF 只是一半，另一半是你得知道它试过。所以两个字段都空才算缺陷。
  report('R01-gate', generated.violations.length === 0 && generated.rewriteSkipped.length === 0,
    { violations: generated.violations, rewriteSkipped: generated.rewriteSkipped });

  const loaded = { rubric: Rubric.parse({ profile: { stack: ['go'] }, weights: { core_stack: 100 } }), version: 'audit-v1', file: '(fixture)' };
  const p = { ...pastedPosting({ jdText: '熟悉 Go', company: 'Review Example', title: '后端工程师', city: '杭州', url: 'https://jobs.example.com/1' }), platform: 'boss' as const, platform_job_id: 'audit-job' };
  const job = ingestPosting(db, p);
  const v = { profileVersion: 'audit-profile', rubricVersion: loaded.version };
  const before = scoreAllJobs(db, loaded, { profileVersion: v.profileVersion })[0]!.trace.final_score;
  // approval 是后来加的必填项（「confirmed_by_user 恒为 1，所以它证明不了有人批准过」）。
  // 这里写的是夹具身份，不是伪造一个人点过 —— 这份脚本跑的全是合成数据。
  const app = recordApplication(db, { postingId: job.postingId, channel: 'form', resumePdf: Buffer.from('%PDF-1.4 fixture'), confirmedByUser: true, approval: { actor: 'reproduce.ts', gesture: 'fixture', note: '缺陷复现脚本，非真实投递' }, now: new Date('2026-09-01T00:00:00Z') });
  ingestPosting(db, { ...p, jd_text: '熟悉 Java' });
  reparseJobs(db, { jobId: job.jobId });
  const cached = scoreAllJobs(db, loaded, { profileVersion: v.profileVersion })[0]!.trace.final_score;
  const forced = scoreAllJobs(db, loaded, { profileVersion: v.profileVersion, force: true })[0]!.trace.final_score;
  report('R02', before === cached && cached !== forced, { before, afterJdChange: cached, force: forced });
  const historical = pipeline(db).find(a => a.id === app.id)!.finalScore;
  report('R03', historical === forced && historical !== before, { scoreAtApplication: before, historicalScoreAfterRecompute: historical });

  ucApply.addEvent(db, { applicationId: app.id, type: 'offer', occurredAt: '2026-09-10T00:00:00Z' });
  ucApply.addEvent(db, { applicationId: app.id, type: 'interview', occurredAt: '2026-09-05T00:00:00Z', source: 'email', confirmed: false });
  const pending = ucApply.listEvents(db, app.id).find(e => !e.confirmed)!;
  ucApply.confirmEvent(db, pending.id);
  const status = pipeline(db).find(a => a.id === app.id)!.status;
  report('R04', status === 'interview', { beforeConfirmation: 'offer', afterConfirmation: status });

  const proposals = proposeEvents(db, [{ messageId: 'audit-mail', subject: '面试邀请', from: 'hr@example.com', date: '2026-09-08T00:00:00Z' }]);
  const first = applyEventProposals(db, proposals);
  const mailEvent = db.prepare('SELECT id FROM application_events WHERE evidence_ref = ?').get('audit-mail') as { id: number };
  ucApply.rejectEvent(db, mailEvent.id);
  const replay = applyEventProposals(db, proposals);
  report('R05', first.written === 1 && replay.written === 1, { writtenBeforeReject: first.written, writtenAfterRejectAndReplay: replay.written });

  const j2 = ingestPosting(db, { ...p, company_name: 'Review Other', platform: 'job51', platform_job_id: 'other', jd_text: '熟悉 Go' });
  scoreAllJobs(db, loaded, { profileVersion: v.profileVersion });
  db.prepare('UPDATE job_scores SET final_score = 99 WHERE job_id = ?').run(j2.jobId);
  const short = queryJobs(db, v, { platforms: ['boss'], limit: 1 });
  const long = queryJobs(db, v, { platforms: ['boss'], limit: 100 });
  report('R06', short.length === 0 && long.length === 1, { limit1: short.length, limit100: long.length });

  const archive = path.join(dir, 'archive-source');
  fs.mkdirSync(path.join(archive, 'src'), { recursive: true });
  fs.writeFileSync(path.join(archive, 'src', 'index.ts'), 'export function stock() { return 1; }');
  const scan = await scanRepo({ full_name: 'archive-demo', local_path: archive, source: 'archive', visibility: 'private', authors: [], exclude: [] });
  const eligible = scan.modules.filter(m => m.touchedByMe).length;
  // `touchedByMe` 对压缩包按设计恒为 false（没有提交历史就没有归因），
  // 所以这个探针修复后仍然是 true。修复的口径是 `proposableModules`：
  // 解读入口不再要求归因，改为按文件数挑，并把归因标成 unavailable。
  const proposable = proposableModules(scan).length;
  report('R07', scan.graph.files.length > 0 && eligible === 0, { sourceFiles: scan.graph.files.length, eligibleModulesForCliPropose: eligible });
  report('R07-fixed', proposable === 0, { proposableModules: proposable });

  try {
    db.transaction(() => {
      setClaimField(db, claim.id, 'verification_status', '待确认', { source: 'manual', note: 'synthetic rollback reproduction' });
      throw new Error('synthetic outer transaction failure');
    })();
  } catch { /* deliberate rollback */ }
  const dbState = (db.prepare('SELECT verification_status s FROM claims WHERE id = ?').get(claim.id) as { s: string }).s;
  const fileState = JSON.parse(fs.readFileSync(claim.file, 'utf8')).verification_status;
  report('R08', dbState !== fileState, { database: dbState, file: fileState });
  const session = startSession(db, { kind: 'real', label: 'Synthetic interview' });
  const turn = addTurn(db, { sessionId: session, question: '请讲内部系统' });
  const privateMarker = 'INTERNAL_REVIEW_ONLY_SYNTHETIC';
  recordAnswer(db, { turnId: turn, answer: privateMarker, verdict: 'shaky' });
  const classified = sessionTurns(db, session)[0]!.visibility;
  const publicWriteup = buildWriteup(db, session, { publicOnly: true });
  report('R11', classified === 'public' && publicWriteup.markdown.includes(privateMarker), {
    noClaimTurnVisibility: classified, privateAnswerIncludedInPublicExport: publicWriteup.markdown.includes(privateMarker),
  });
  console.log(JSON.stringify({ baseline: '578881e54ea09d4bcdc1e1adfac492bd490165e2 + existing working changes', findings }, null, 2));
} finally {
  db.close();
  if (previousDataDir === undefined) delete process.env.ASSIT_DATA_DIR;
  else process.env.ASSIT_DATA_DIR = previousDataDir;
  fs.rmSync(dir, { recursive: true, force: true });
}
