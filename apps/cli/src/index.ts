#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import { IgnoreReason } from '@assit/contract';
import {
  proposableModules,
  ghStatus,
  saveToken as ghSaveToken,
  forgetToken as ghForgetToken,
  readProfileDraft,
  importArchiveRepo,
  listMyRepos,
  ucResume,
  addExerciseToLibrary,
  addPointToLibrary,
  trackBoard,
  extraTech as ucExtraTech,
  rubricOrNull,
  ucApply,
  ucGuard,
  ucIngest,
  ucJobs,
  addLocalRepo,
  cloneRepo,
  parseRepoRef,
  removeRepo,
  repoStatuses,
  updateRepo,
  ALL_TASKS,
  LOCAL_ENGINES,
  buildRegistry,
  localInferenceStatus,
  useLocalModel,
  bossCopy,
  createPrepPack,
  latestPrepPack,
  buildUserProvider,
  providerSpecOf,
  readProviderConfig,
  routesWithConfig,
  type Provider,
  type ProviderEntry,
  type ProviderSpec,
  complete,
  collect,
  addQuestion,
  addTurn,
  CATEGORY_TO_EVENT,
  claimDrillStats,
  claimsToReview,
  classifyBySubject,
  clearLock,
  currentProfileVersion,
  engineStatus,
  installSystemModel,
  detectBackend,
  drillBoard,
  dueToday,
  endSession,
  ensureDir,
  explainModule,
  findChrome,
  fetchRecent,
  funnel,
  APPLICATION_EVENT_TYPES,
  analyzeSession,
  applyEventProposals,
  blessFirstRun,
  proposeEvents,
  guardStatus,
  saveWriteup,
  revokeFirstRun,
  ingestPosting,
  isGitRepo,
  listAuthors,
  loadFactsOrThrow,
  loadReposOnly,
  deleteRecordingAudio,
  gatherProbeContext,
  getPassword,
  gradeQuestion,
  knownDomainsFromApplications,
  generateProbes,
  listRecordings,
  AgentBrowserCliBridge,
  applicationSnapshot,
  applyRegistrySync,
  doctorRegistry,
  fetchUpstreamEntries,
  loadRegistry,
  loadSources,
  logApplicationEvent,
  setPassword,
  openDb,
  pastedPosting,
  parseSplitOutput,
  paths,
  pipeline,
  readDataPointer,
  preflight,
  pruneRecordings,
  persistExplanation,
  persistScan,
  proposeClaims,
  registryStats,
  registryToSourcesYaml,
  recordAnswer,
  recordApplication,
  importRecording,
  planRegistrySync,
  reparseJobs,
  runSource,
  scanRepo,
  allTemplates,
  probeLatex,
  skeletonMap,
  explainMap,
  renderMapHtml,
  mapPayload,
  mapVisibility,
  writeMapFile,
  sessionSummary,
  startSession,
  scoreAllJobs,
  sourceHealth,
  writeBackRegistry,
  userConfigFile,
  writeDataPointer,
  seeking,
  screenResume,
  parseMarkdownQuestions,
  importMarkdownQuestions,
  designTrackFromMarkdown,
  expandQuestions,
  acceptProposal,
  adoptVersion,
  diffVersions,
  listVersions,
  unadoptVersion,
  createBackup,
  restoreBackup,
  verifyBackup,
  writeIcs,
  syncFacts,
  transcribeRecording,
  validateFacts,
  validateRubricFile,
  type Finding,
} from '@assit/core';
import { GuardViolation, PrivacyBlocked } from '@assit/core';
import { TEMPLATE_NAMES, scaffold } from './scaffold.js';

const program = new Command();
program
  .name('assit')
  .description('个人求职工作台 · 事实库 → 定制简历 → 岗位池 → 可解释打分')
  .version('0.0.1');

const C = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

function printFindings(findings: Finding[]): void {
  const order = { error: 0, warn: 1, info: 2 } as const;
  const sorted = [...findings].sort((a, b) => order[a.severity] - order[b.severity]);
  for (const f of sorted) {
    const tag =
      f.severity === 'error' ? C.red('ERROR') : f.severity === 'warn' ? C.yellow(' WARN') : C.dim(' INFO');
    const where = f.where ? C.dim(` ${f.where}`) : '';
    console.log(`${tag}  ${f.file}${where}`);
    console.log(`       ${f.message}`);
    if (f.hint) console.log(C.dim(`       ↳ ${f.hint}`));
  }
}

program
  .command('init')
  .description('在 data/facts/ 生成事实库模板（档案、一条示例主张、仓库清单）')
  .option('--force', '覆盖已存在的文件（会先备份成 .bak-<时间戳>）')
  .option('--only <names>', `只生成这几份，逗号分隔：${TEMPLATE_NAMES.join(' / ')}`)
  .action((opts) => {
    const only = opts.only ? String(opts.only).split(',').map((x: string) => x.trim()) : undefined;
    const { created, backedUp } = scaffold(Boolean(opts.force), only);
    if (created.length === 0) {
      console.log('这些文件都已存在，没有覆盖任何东西。要重来加 --force。');
      console.log(C.dim(`  只想重新生成某一份：assit init --force --only rubric`));
      return;
    }
    backedUp.forEach(([f, bak]) =>
      console.log(`${C.yellow('backup ')}  ${path.relative(process.cwd(), f)} → ${path.basename(bak)}`),
    );
    created.forEach((f) => console.log(`${C.green('created')}  ${path.relative(process.cwd(), f)}`));
    console.log('');
    console.log(C.bold('下一步：'));
    console.log('  1. 用编辑器填 data/facts/profile.yaml —— 登记字段照抄真实信息，这些永不被改写');
    console.log('  2. 在 data/facts/claims/ 里写 2–3 条主张（照着示例改）');
    console.log('  3. assit validate');
    console.log('');
    console.log(C.dim('  data/facts/ 建议单独做成一个私有 git 仓库：这是整个项目唯一不可重建的数据。'));
  });

program
  .command('validate')
  .description('校验事实库：schema、必填、日期、证书有效期、主张状态一致性')
  .option('--stale-months <n>', '超过多少个月未复核就提示转「已过期」', '12')
  .option('--json', '输出 JSON（给 agent 用）')
  .action((opts) => {
    const res = validateFacts({ staleMonths: Number(opts.staleMonths) });
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.ok ? 0 : 1);
    }
    const errs = res.findings.filter((f) => f.severity === 'error').length;
    const warns = res.findings.filter((f) => f.severity === 'warn').length;
    const infos = res.findings.length - errs - warns;
    if (res.findings.length > 0) printFindings(res.findings);
    console.log('');
    console.log(
      res.ok
        ? C.green(`通过 · ${warns} 个警告 / ${infos} 条提示`)
        : C.red(`未通过 · ${errs} 个错误 / ${warns} 个警告`),
    );
    if (res.ok && res.facts) {
      console.log(C.dim(`  主张 ${res.facts.claims.length} 条，仓库 ${res.facts.repos.repos.length} 个`));
    }
    process.exit(res.ok ? 0 : 1);
  });

program
  .command('sync')
  .description('把事实库文件导入 SQLite（文件是真源，SQLite 只是索引层）')
  .action(() => {
    const facts = loadFactsOrThrow();
    const db = openDb();
    const r = syncFacts(db, facts);
    console.log(`档案字段 ${r.profileFields} · 档案记录 ${r.profileRecords} · 仓库 ${r.repos}`);
    console.log(
      `主张：新增 ${r.claimsInserted} · 更新 ${r.claimsUpdated} · 未变 ${r.claimsUnchanged}`,
    );
    if (r.events > 0) console.log(C.yellow(`记录了 ${r.events} 条状态变更事件（claim_events）`));
    console.log(C.dim(`  ${paths.db}`));
    db.close();
  });

program
  .command('providers')
  .description('列出配置的模型接入点、各自能处理的最高敏感级，以及这台机器上的本机推理服务')
  .option('--use-local <engine>', '用本机推理服务里的一个模型（ollama / lmstudio），配合 --model')
  .option('--model <name>', '--use-local 要用的模型名，必须是那一家现在列得出来的')
  .action(async (opts: { useLocal?: string; model?: string }) => {
    // 选模型是唯一的写操作，而且要两个参数都给：不替人挑模型
    if (opts.useLocal || opts.model) {
      if (!opts.useLocal || !opts.model) throw new Error('--use-local 和 --model 要一起给');
      const r = await useLocalModel(opts.useLocal as never, opts.model);
      console.log(`${C.green('ok')} ${r.id} 用 ${r.model}，按本机推理对待（可以处理保密级内容）`);
      console.log(C.dim('  这是你的声明：系统证实不了那个端口后面不是一条转发到云端的中转。'));
    }

    // 用户在桌面端配的接入点也要列出来，而且路由表必须是实际生效的那份 ——
    // 打印一份默认表、应用里跑另一份，是两个都「正常工作」但各说各话的界面，
    // 那种不一致最难自己想明白。
    let cfg: ProviderEntry[] = [];
    let cfgError: string | null = null;
    try {
      cfg = readProviderConfig().providers;
    } catch (e) {
      cfgError = (e as Error).message;
    }
    if (cfgError) console.log(C.red(`模型配置读不了：${cfgError}`));

    console.log(C.bold('provider              类型    最高敏感级  可用  说明'));
    // 用户配的必须用 buildUserProvider —— 它按 protocol 分派并且从钥匙串取 key。
    const rows: { spec: ProviderSpec; provider: Provider; note: string }[] = [];
    for (const e of cfg) {
      const spec = providerSpecOf(e);
      rows.push({
        spec,
        provider: buildUserProvider(e),
        note: `${e.enabled ? '' : '已停用 · '}${e.label || e.id}${
          spec.kind === 'local' ? ' · 本机推理，内容不出本机' : ` · 云端，最高只能处理 ${spec.max_visibility}`
        }`,
      });
    }
    if (rows.length === 0) console.log(C.dim('  （一个都没配）'));
    for (const { spec, provider, note } of rows) {
      const ok = await provider.isAvailable();
      console.log(
        `${spec.id.padEnd(21)} ${spec.kind.padEnd(7)} ${spec.max_visibility.padEnd(11)} ` +
          `${ok ? C.green(' ✓  ') : C.dim(' ✗  ')}  ${C.dim(note)}`,
      );
    }

    console.log('');
    console.log(C.bold('本机推理'));
    const local = await localInferenceStatus({ version: 1, providers: cfg });
    for (const e of local.engines) {
      const head = `  ${e.label.padEnd(10)} `;
      if (!e.running) {
        console.log(head + C.dim(e.chosen ? `没开 · 选过 ${e.chosen.model}` : `没检测到 · ${e.site}`));
        continue;
      }
      const chosen = e.chosen
        ? e.chosen.missing
          ? C.yellow(`选过的 ${e.chosen.model} 已经不在了`)
          : C.green(`在用 ${e.chosen.model}`)
        : C.yellow('还没选模型');
      console.log(head + `开着 · ${e.models.length} 个模型 · ${chosen}`);
      if (!e.chosen && e.models.length > 0) {
        console.log(C.dim(`             assit providers --use-local ${e.engine} --model ${e.models[0]}`));
      }
    }
    if (local.others.length > 0) console.log(C.dim(`  另外手动配的本机接入点：${local.others.join('、')}`));

    console.log('');
    console.log(C.bold('任务路由（实际生效的）'));
    const routes = cfgError ? {} : routesWithConfig();
    for (const task of ALL_TASKS) {
      const r = routes[task];
      const rest = r && r.fallback.length ? ` ${C.dim(`→ ${r.fallback.join(' → ')}`)}` : '';
      console.log(`  ${task.padEnd(20)} ${r ? r.provider + rest : C.dim('（没有接入点）')}`);
    }
    console.log(C.dim('  接入点在应用的「设置」里配。'));
    console.log('');
    console.log(
      C.dim(
        '  nda 的载荷只有本机推理能处理；没有它时，保密级的仓库和主张会被路由层拦下 —— 这是设计如此。',
      ),
    );
  });

program
  .command('resume')
  .description('按 JD 生成定制简历（PDF + bullet↔证据对照表）')
  .option('--jd <file>', 'JD 文件路径，用 - 表示从 stdin 读')
  .option('--job <id>', '用这个岗位的 JD 存档（和 --jd 二选一）')
  .option('--target <role>', '目标岗位标签，用于 allowed_uses 过滤与文件命名')
  .option('--label <name>', '这一版的名字')
  .option('--draft', '草稿模式：允许「待确认」主张进来，并标出 claim id', false)
  .option('--rewrite', '调模型改写措辞（受责任等级与占位符校验约束）', false)
  .option('--max <n>', '最多选几条主张', '8')
  .option('--template <id>', '用哪套模板（assit templates 看全部）', 'classic')
  .action(async (opts) => {
    if (!opts.jd && !opts.job) throw new Error('要么 --jd <文件>，要么 --job <岗位 id>');
    const jdText = opts.jd
      ? (opts.jd === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(opts.jd), 'utf8'))
      : '';
    if (opts.jd && !jdText.trim()) throw new Error('JD 是空的');

    const db = openDb();
    try {
      // --job 走存档的那份 JD：岗位会改 JD，而你要投的是你看到的这个岗位
      const r = await ucResume.generateForJob(db, {
        jobId: opts.job,
        jdText: jdText || undefined,
        targetRole: opts.target,
        label: opts.label,
        mode: opts.draft ? 'draft' : 'final',
        rewrite: Boolean(opts.rewrite),
        max: Number(opts.max),
        template: opts.template,
      });
      if (r.company) console.log(C.dim(`按存档 JD 生成：${r.company} · ${r.title}`));
      // 选了 LaTeX 却拿到 HTML 排版，必须说出来 —— 默默换一套排版，
      // 人会以为这个模板本来就长这样
      if (r.templateNote) console.log(C.yellow(r.templateNote));
      else console.log(C.dim(`模板：${r.templateUsed}`));

      console.log(C.bold(`选中 ${r.bullets.length} 条主张`));
      r.bullets.forEach((b, i) => {
        console.log(
          `  ${String(i + 1).padStart(2)}. [${b.claimId}] ${C.dim(`分 ${b.score}`)}` +
            `${b.rewritten ? C.dim(' · 已改写') : ''}`,
        );
        console.log(`      ${b.text}`);
      });
      if (r.rewriteSkipped.length > 0) {
        console.log('');
        console.log(C.yellow('以下改写被回退（越级用词或丢失占位符）：'));
        r.rewriteSkipped.forEach((s) => console.log(`  ${s.claimId}: ${s.reason}`));
      }
      if (r.droppedMetrics.length > 0) {
        console.log('');
        console.log(C.yellow('这一版没提的数字（还没确认）：'));
        r.droppedMetrics.forEach((d) => console.log(`  ${d.claimId}: ${d.names.join('、')}`));
        console.log(C.dim('  补上它们，这几条会明显更有分量。'));
      }
      if (r.violations.length > 0) {
        console.log('');
        console.log(C.yellow('闸门提示：'));
        r.violations.forEach((v) => console.log(`  [${v.kind}] ${v.message}`));
      }
      console.log('');
      if (r.pdfPath) console.log(`${C.green('PDF')}        ${r.pdfPath}`);
      else console.log(`${C.yellow('PDF 跳过')}   ${r.pdfError}`);
      console.log(`${C.green('HTML')}       ${r.htmlPath}`);
      console.log(`${C.green('对照表')}     ${r.mappingPath}`);
      console.log(C.dim(`JD 快照     ${r.jdSha256.slice(0, 16)}`));
      console.log('');
      console.log(C.dim('面试前一晚看对照表，不要看简历本身。'));
    } catch (e) {
      if (e instanceof GuardViolation) {
        console.error(C.red('诚实性闸门拦下了这次渲染：'));
        e.violations.forEach((v) => console.error(`  [${v.kind}] ${v.message}${v.detail ? `\n      ${C.dim(v.detail)}` : ''}`));
        console.error('');
        console.error(C.dim('加 --draft 可以先出一版草稿看看效果，但草稿不该投出去。'));
        process.exit(2);
      }
      throw e;
    } finally {
      db.close();
    }
  });

program
  .command('boss')
  .description('BOSS 在线简历文案：个人优势 + 项目描述，按页面字数上限裁好，逐段复制。不按岗位出、不调模型')
  .option('--job <id>', '用这个岗位的 JD 存档给关键词排序（不改变选哪些主张）')
  .action((opts: { job?: string }) => {
    const db = openDb();
    try {
      const r = bossCopy(db, loadFactsOrThrow(), { jobId: opts.job });
      if (r.note) console.log(C.yellow(r.note));
      if (r.fields.length === 0) {
        console.log(C.yellow('没有一条能用的主张。先去主张账本把它们核一遍。'));
      }
      for (const f of r.fields) {
        const count = `${f.chars}/${f.max}`;
        const flag = f.over ? C.red(`${count} 超了`) : f.short ? C.yellow(`${count} 偏短（建议 ≥ ${f.min}）`) : C.dim(count);
        console.log('');
        console.log(`${C.bold(f.title)} · ${flag}`);
        console.log(f.text);
        if (f.dropped.length > 0) console.log(C.yellow(`  塞不下，略过了 ${f.dropped.length} 条：${f.dropped.join('、')}`));
      }
      if (r.excluded.length > 0) {
        console.log('');
        console.log(C.yellow('没进文案的主张：'));
        r.excluded.forEach((e) => console.log(`  ${e.claimId}：${e.reason}`));
      }
      if (r.keywords.skip.length > 0) {
        console.log('');
        console.log(C.dim(`JD 提到但你没有证据的词，没写进去：${r.keywords.skip.join('、')}`));
      }
      console.log('');
      console.log(C.dim('经历描述没出：页面上限还没确认，而且主张还挂不到具体雇主上。'));
      console.log(C.dim(`字数上限来源：${r.limits.source}`));
    } finally {
      db.close();
    }
  });

function pickRepos(name?: string) {
  const all = loadReposOnly().repos;
  if (all.length === 0) {
    throw new Error(
      'data/facts/repos.yaml 里没有仓库。填上你手选的 3–5 个（别全量），每个要有 local_path、visibility 和 authors。',
    );
  }
  if (!name) return all;
  const hit = all.filter((r) => r.full_name === name || r.full_name.endsWith(`/${name}`));
  if (hit.length === 0) {
    throw new Error(`repos.yaml 里没有 ${name}。现有：${all.map((r) => r.full_name).join('、')}`);
  }
  return hit;
}

/**
 * `assit repo ...` —— 把自己的仓库接进来。
 *
 * 「接一个仓库」是候选主张、代码证据、项目图谱这一整条链路的第一步。
 */
const repo = program.command('repo').description('管理要解析的代码仓库');

repo
  .command('add')
  .description('接入一个仓库：本地目录，或 GitHub 地址（会克隆到 data/repos/）')
  .argument('<ref>', '本地路径、https://github.com/org/name、git@github.com:org/name.git 或 org/name')
  .option('--visibility <v>', 'public | private | nda —— 决定代码能不能发给云端模型', 'private')
  .option('--author <id...>', '你在这个仓库用过的 git 身份（可多个）')
  .option('--name <full_name>', '登记名，默认从 remote 或目录名推')
  .action(async (ref: string, opts) => {
    const vis = opts.visibility as 'public' | 'private' | 'nda';
    if (!['public', 'private', 'nda'].includes(vis)) throw new Error('visibility 只能是 public / private / nda');
    const local = path.resolve(ref.replace(/^~/, process.env.HOME ?? '~'));
    let entry;
    if (fs.existsSync(local) && fs.statSync(local).isDirectory()) {
      entry = await addLocalRepo({ localPath: local, fullName: opts.name, visibility: vis, authors: opts.author });
      console.log(C.green('✓') + ` 已登记 ${entry.full_name}`);
    } else {
      const r = parseRepoRef(ref);
      console.log(C.dim(`克隆 ${r.fullName} …（完整历史，归因要用）`));
      const res = await cloneRepo(ref, { visibility: vis, authors: opts.author });
      entry = res.entry;
      console.log(
        C.green('✓') +
          ` ${res.alreadyThere ? '已存在，直接登记' : `克隆完成（${res.via}）`}：${res.localPath}`,
      );
    }
    if (!entry.authors.length) {
      console.log('');
      console.log(C.yellow('authors 还是空的 —— 归因结果会是空的，一条候选主张都出不来。'));
      console.log(C.dim(`  跑 \`assit authors ${entry.local_path}\` 看有哪些身份，再 \`assit repo set ${entry.full_name} --author <邮箱>\``));
    }
    console.log(C.dim(`  visibility=${entry.visibility}${entry.visibility === 'public' ? '' : ' —— 代码只走本地模型'}`));
  });

const profileGithub = (): string | null => {
  try {
    return readProfileDraft().fields?.github ?? null;
  } catch {
    return null;
  }
};

repo
  .command('token')
  .description('存一个 GitHub 细粒度 PAT 到系统钥匙串（没装 gh 时用这条）')
  .option('--forget', '从钥匙串删掉', false)
  .action(async (opts) => {
    if (opts.forget) {
      console.log(ghForgetToken() ? C.green('✓ 已从钥匙串删除') : C.dim('钥匙串里本来就没有'));
      return;
    }
    // 从 stdin 读，不做成命令行参数 —— argv 会进 shell 历史，
    // 也会被同机任何进程 ps 看到
    if (process.stdin.isTTY) {
      console.log(C.dim('把 token 贴进来然后回车（不会回显在历史里）：'));
    }
    const token = fs.readFileSync(0, 'utf8').trim();
    const r = await ghSaveToken(token);
    console.log(C.green('✓') + ` 已存进系统钥匙串，身份：${r.login}`);
    console.log(C.dim('  它不进数据库、不进配置文件、不进日志，也读不回来 —— 只能删了重存。'));
  });

repo
  .command('mine')
  .description('列出你 GitHub 上的仓库（gh → PAT → 匿名，按可用性降级）')
  .action(async () => {
    const st = await ghStatus({ profileGithub: profileGithub() });
    const TIER: Record<string, string> = {
      gh: 'GitHub CLI（凭据不经我们的手）',
      pat: '个人访问令牌（在系统钥匙串里）',
      anonymous: '匿名（只看得到公开仓库）',
      none: '不可用',
    };
    console.log(C.dim(`接入方式：${TIER[st.tier]}${st.login ? ` · ${st.login}` : ''}`));
    if (st.reason) console.log(st.available ? C.dim(`  ${st.reason}`) : C.yellow(st.reason));
    if (!st.available) return;
    if (!st.canSeePrivate) console.log(C.yellow('  这一档看不到私有仓库。'));
    const db = openDb();
    try {
      const mine = new Set((await repoStatuses()).map((r) => r.full_name));
      for (const r of await listMyRepos(100, { profileGithub: profileGithub() })) {
        const mark = mine.has(r.fullName) ? C.green(' ✓已接入') : '';
        console.log(`${r.fullName}${r.isPrivate ? C.dim(' [私有]') : ''}${mark}`);
        if (r.description) console.log(C.dim(`  ${r.description}`));
      }
      console.log('');
      console.log(C.dim('  接一个：assit repo add <org/name>'));
    } finally {
      db.close();
    }
  });

repo
  .command('import')
  .description('导入一个代码压缩包（≤20MB）。没有提交历史 → 只能出结构，不能归因')
  .argument('<zip>', '.zip / .tar.gz')
  .option('--name <name>', '登记名')
  .option('--visibility <v>', 'public | private | nda', 'private')
  .action(async (zip: string, opts) => {
    const r = await importArchiveRepo(path.resolve(zip), {
      name: opts.name,
      visibility: opts.visibility as 'public' | 'private' | 'nda',
    });
    console.log(C.green('✓') + ` 已导入 ${r.entry.full_name}：${r.files} 个文件`);
    console.log(C.dim('  压缩包没有提交历史，做不了归因 —— 能出结构和解读，'));
    console.log(C.dim('  但「哪些代码是你写的」要你自己在主张的「边界」里写。'));
  });

repo
  .command('list')
  .description('已接入的仓库，以及归因匹配到了多少提交')
  .action(async () => {
    const rows = await repoStatuses();
    if (rows.length === 0) {
      console.log(C.dim('还没有接入仓库。`assit repo add <路径或 GitHub 地址>`'));
      return;
    }
    for (const r of rows) {
      const bad = !r.exists ? C.red('路径不存在') : !r.isGit ? C.red('不是 git 仓库') : '';
      console.log(`${C.bold(r.full_name)}  ${C.dim(r.visibility)}  ${bad}`);
      console.log(C.dim(`  ${r.local_path}`));
      if (r.isGit) {
        const hit = r.myCommits === 0 ? C.red('0') : C.green(String(r.myCommits));
        console.log(`  归因：${hit} / ${r.totalCommits} 个提交是你的（authors: ${r.authors.join('、') || C.red('空')}）`);
        if (r.myCommits === 0 && r.identities.length) {
          console.log(C.dim(`  仓库里最活跃的身份：${r.identities.slice(0, 3).map((i) => i.identity).join('、')}`));
        }
      }
    }
  });

repo
  .command('set')
  .description('改一个已接入仓库的字段')
  .argument('<full_name>')
  .option('--visibility <v>', 'public | private | nda')
  .option('--author <id...>', '覆盖 authors')
  .option('--since <date>', '只看这个日期之后的提交')
  .action((fullName: string, opts) => {
    const patch: Record<string, unknown> = {};
    if (opts.visibility) patch.visibility = opts.visibility;
    if (opts.author) patch.authors = opts.author;
    if (opts.since) patch.since = opts.since;
    if (Object.keys(patch).length === 0) throw new Error('没有要改的字段');
    const e = updateRepo(fullName, patch as never);
    console.log(C.green('✓') + ` ${e.full_name}：visibility=${e.visibility}，authors=${e.authors.join('、') || '空'}`);
  });

repo
  .command('rm')
  .description('从 repos.yaml 里移除（不删本地文件）')
  .argument('<full_name>')
  .action((fullName: string) => {
    console.log(removeRepo(fullName) ? C.green('✓ 已移除') : C.dim('repos.yaml 里没有这一条'));
  });

program
  .command('authors')
  .description('列出一个仓库里出现过的 git 身份，用来填 repos.yaml 的 authors')
  .argument('<path>', '仓库本地路径')
  .option('--since <date>', '只看这个日期之后的提交')
  .action(async (repoPath: string, opts) => {
    const dir = path.resolve(repoPath.replace(/^~/, process.env.HOME ?? '~'));
    if (!(await isGitRepo(dir))) throw new Error(`${dir} 不是 git 仓库`);
    const rows = await listAuthors(dir, opts.since);
    console.log(C.bold('提交数   身份'));
    for (const r of rows.slice(0, 20)) {
      console.log(`${String(r.commits).padStart(6)}   ${r.identity}`);
    }
    console.log('');
    console.log(C.dim('  把你用过的都填进 repos.yaml 的 authors —— 人在不同时期用不同 git 邮箱是常态，'));
    console.log(C.dim('  只填一个会让归因少算一半。'));
  });

/**
 * `assit track` —— 技术学习路线。
 *
 * 只有指针和我自己写的练习题面，第三方站点的内容一个字都不进这个仓库。
 */
const track = program.command('track').description('技术学习路线（Go / Java / Python / MySQL / Redis）');

track
  .command('list')
  .description('列出路线与进度')
  .action(() => {
    const db = openDb();
    try {
      for (const t of trackBoard(db, ucExtraTech())) {
        const mine = t.mine ? C.green(' ✓ 你的技术栈') : '';
        console.log(`${C.bold(t.id.padEnd(8))}${t.label}${mine}`);
        console.log(C.dim(`  ${t.note}`));
        console.log(C.dim(`  ${t.stages.length} 段 · 题库 ${t.inLibrary} 题 · 今天到期 ${t.due}`));
      }
      console.log('');
      console.log(C.dim('  assit track show <id> 看某一条'));
    } finally {
      db.close();
    }
  });

track
  .command('show')
  .description('展开一条路线：要点、推荐阅读、代码练习')
  .argument('<id>', 'go / java / python / mysql / redis')
  .action((id: string) => {
    const db = openDb();
    try {
      const t = trackBoard(db, ucExtraTech()).find((x) => x.id === id);
      if (!t) throw new Error(`没有这条路线：${id}`);
      console.log(C.bold(t.label) + C.dim(`  ${t.note}`));
      for (const [i, s] of t.stages.entries()) {
        console.log('');
        const state = s.inLibrary === 0 ? C.dim('题库里还没有') : `题库 ${s.inLibrary} 题 · 到期 ${s.due}`;
        console.log(`${C.bold(`${i + 1}. ${s.title}`)}  ${state}`);
        for (const [pi, p] of s.pointList.entries()) {
          console.log(C.dim(`   · ${p}`) + C.dim(`  [p${pi}]`));
        }
        for (const r of s.reading) console.log(C.dim(`   📖 ${r.site} · ${r.title}  ${r.url}`));
        for (const ex of s.exerciseList) {
          const added = s.addedExercises.includes(ex.id) ? C.green(' 已在题库') : '';
          console.log(`   ${C.bold('练习')} [${ex.id}] ${ex.task}${added}`);
          for (const c of ex.checks) console.log(C.dim(`        追问：${c}`));
        }
      }
      console.log('');
      console.log(C.dim(`  加进题库：assit track add ${id} <段号> --exercise <id>  或  --point <n>`));
    } finally {
      db.close();
    }
  });

track
  .command('add')
  .description('把一条练习或一个要点加进题库')
  .argument('<trackId>')
  .argument('<stageId>', '段 id，如 go-concurrency')
  .option('--exercise <id>', '练习 id')
  .option('--point <n>', '要点序号（从 0 开始）')
  .action((trackId: string, stageId: string, opts) => {
    const db = openDb();
    try {
      const r = opts.exercise
        ? addExerciseToLibrary(db, trackId, stageId, opts.exercise)
        : addPointToLibrary(db, trackId, stageId, Number(opts.point ?? 0));
      console.log(r.created ? C.green('✓ 已加进题库') : C.dim('这道已经在库里了'));
      console.log(C.dim('  来源写着 track:… —— 它是我出的练习，不是面经真题，复习权重不一样。'));
    } finally {
      db.close();
    }
  });

program
  .command('scan')
  .description('扫描仓库：结构层 + 归因层 + 求交（不调模型）')
  .option('--repo <name>', '只扫这一个，默认全部')
  .option('--min-share <n>', '模块里我的改动占比低于此值不算「碰过」', '0.15')
  .option('--min-commits <n>', '也要求至少这么多次提交', '2')
  .option('--max-commits <n>', '最多读多少个提交（大仓库用）')
  .action(async (opts) => {
    const db = openDb();
    try {
      for (const repo of pickRepos(opts.repo)) {
        const scan = await scanRepo(repo, {
          minShare: Number(opts.minShare),
          minCommits: Number(opts.minCommits),
          maxCommits: opts.maxCommits ? Number(opts.maxCommits) : undefined,
        });
        const { modules } = persistScan(db, scan);
        const touched = scan.modules.filter((m) => m.touchedByMe);

        console.log(C.bold(`\n${repo.full_name}`) + C.dim(`  ${repo.visibility}`));
        console.log(
          `  结构 ${scan.graph.files.length} 文件 / ${modules} 模块 · ` +
            `归因 ${scan.attribution.myCommits.length}/${scan.attribution.totalCommits} 次提交是你的 · ` +
            C.green(`求交 ${touched.length} 个模块算你碰过`),
        );
        for (const d of scan.diagnostics) console.log(C.yellow(`  ⚠ ${d}`));
        if (touched.length > 0) console.log('');
        for (const m of touched.slice(0, 15)) {
          console.log(
            `  ${C.green('●')} ${m.path.padEnd(34)} ` +
              C.dim(
                `${m.myCommits} 提交 +${m.myAdded}/-${m.myDeleted} · 占比 ${(m.myShare * 100).toFixed(0)}% · ` +
                  (m.otherAuthors > 0 ? `另有 ${m.otherAuthors} 人` : '只有你'),
              ),
          );
        }
      }
      console.log('');
      console.log(C.dim('  下一步：assit propose --repo <name>（这一步会调模型，受 visibility 拦截）'));
    } finally {
      db.close();
    }
  });

program
  .command('templates')
  .description('简历模板：十套内置（HTML 五、LaTeX 五）+ 自己导入的')
  .action(async () => {
    const tex = await probeLatex();
    for (const t of allTemplates()) {
      const eng = t.engine === 'latex' ? C.dim('[LaTeX]') : C.dim('[HTML] ');
      const warn = t.engine === 'latex' && !tex.engine ? C.yellow(' 会退回 HTML') : '';
      console.log(`${eng} ${C.bold(t.id.padEnd(12))} ${t.name}${t.custom ? C.green(' 自己导入') : ''}${warn}`);
      console.log(C.dim(`        ${t.note}`));
      if (t.credit) console.log(C.dim(`        版式参考 ${t.credit.source}（${t.credit.license}）${t.credit.url}`));
    }
    console.log('');
    if (tex.engine) {
      console.log(C.dim(`  LaTeX 引擎：${tex.engine.cmd}`));
    } else {
      console.log(C.yellow('  本机没有 LaTeX 引擎，那五套会退回 HTML 排版（内容一样，排版没那么讲究）。'));
      tex.install.forEach((i) => console.log(C.dim(`    ${i}`)));
    }
  });

program
  .command('map')
  .description('生成代码地图：模块 + 依赖 + 归因，自包含 HTML')
  .requiredOption('--repo <name>', '仓库名')
  .option('--skeleton', '不调模型，只出骨架图', false)
  .option('--show-payload', '把会发给模型的内容打出来，不生成', false)
  .option('--min-share <n>', '「碰过」的门槛', '0.15')
  .option('--min-commits <n>', '同上', '2')
  .option('-o, --out <file>', '输出路径')
  .action(async (opts) => {
    const db = openDb();
    try {
      const repo = pickRepos(opts.repo)[0]!;
      const scan = await scanRepo(repo, {
        minShare: Number(opts.minShare),
        minCommits: Number(opts.minCommits),
      });

      // 放宽敏感级之前先让人看见要发什么。
      // 「相信我，只有结构」和「这就是全文，你自己看」是两回事。
      if (opts.showPayload) {
        console.log(mapPayload(scan).text);
        return;
      }

      const vis = mapVisibility(repo);
      if (!opts.skeleton) {
        console.log(
          C.dim(
            `解读走任务路由 code_map，敏感级 ${vis}` +
              (vis !== repo.visibility ? `（仓库是 ${repo.visibility}，地图这一层单独放宽过）` : '') +
              '。载荷只有路径和 import 边，不含任何文件内容 —— `--show-payload` 可以原样看。',
          ),
        );
      }

      const r = await explainMap(scan, { db, skeletonOnly: Boolean(opts.skeleton) });
      const file =
        opts.out ?? path.join(paths.out, 'maps', `${repo.full_name.replace(/[^a-zA-Z0-9]+/g, '-')}.html`);
      writeMapFile(renderMapHtml(r.map), file);

      console.log('');
      console.log(
        `${C.green('代码地图')}   ${r.map.nodes.length} 个模块 · ${r.map.edges.length} 条依赖 → ${file}`,
      );
      if (!r.explained) {
        console.log(C.dim('  骨架图：模块、依赖、归因都算出来了，没有跑解读。'));
      } else {
        console.log(
          C.dim(`  解读自 ${r.provider}${r.cacheHit ? '（命中缓存）' : ''}${r.repaired ? ' · 跑过一轮修复' : ''}`),
        );
      }
      if (r.map.unidentified.length) {
        console.log(
          C.yellow(`  ${r.map.unidentified.length} 个模块没能识别职责`) +
            C.dim(' —— 看不出来就是看不出来，结构和归因照样是真的。'),
        );
      }
      const d = r.dropped;
      if (d.nodes.length || d.edges.length || d.sources.length) {
        console.log(
          C.yellow('  校验器丢掉了模型编的内容：') +
            C.dim(
              [
                d.nodes.length ? `${d.nodes.length} 个不存在的模块` : '',
                d.edges.length ? `${d.edges.length} 条不存在的依赖` : '',
                d.sources.length ? `${d.sources.length} 条核不过的文件引用` : '',
              ]
                .filter(Boolean)
                .join('、'),
            ),
        );
      }
    } catch (e) {
      if (e instanceof PrivacyBlocked) {
        console.error(C.red(e.message));
        console.error('');
        console.error(C.dim('  地图的载荷只有结构，没有代码内容。要让它走云端，'));
        console.error(C.dim('  在 repos.yaml 里给这个仓库单独写 map_visibility: public。'));
        console.error(C.dim('  或者 `--skeleton` —— 不调模型也能出一张模块、依赖、归因齐全的图。'));
        process.exit(2);
      }
      throw e;
    } finally {
      db.close();
    }
  });

program
  .command('propose')
  .description('解读你碰过的模块，生成「待确认」候选主张 + 复核清单（调模型）')
  .requiredOption('--repo <name>', '仓库名')
  .option('--module <path>', '只解读这一个模块')
  .option('--max-modules <n>', '最多解读几个模块', '6')
  .option('--min-share <n>', '与 scan 保持一致的「碰过」门槛', '0.15')
  .option('--min-commits <n>', '同上', '2')
  .option('--max-files <n>', '每个模块最多读几个文件进上下文', '6')
  .option('--force', '覆盖已存在的候选主张文件', false)
  .action(async (opts) => {
    const db = openDb();
    try {
      const repo = pickRepos(opts.repo)[0]!;
      const scan = await scanRepo(repo, {
        minShare: Number(opts.minShare),
        minCommits: Number(opts.minCommits),
      });
      const { repoId } = persistScan(db, scan);

      // 压缩包没有提交历史，`touchedByMe` 恒为 false（code-review R07）。
      // 那不是「你没碰过这些模块」，是这份材料回答不了这个问题 ——
      // 所以按文件数挑模块，归因标成 unavailable，边界留给人写。
      const noGit = repo.source === 'archive';
      let targets = proposableModules(scan);
      if (opts.module) targets = targets.filter((m) => m.path === opts.module);
      if (noGit && targets.length > 0) {
        console.log(C.yellow('这是压缩包导入的仓库：没有提交历史，做不了归因。'));
        console.log(C.dim('  只出结构和解读；每条候选主张的「边界」要你自己补，'));
        console.log(C.dim('  补之前它进不了最终简历。'));
      }
      if (targets.length === 0) {
        console.log(C.yellow('没有可解读的模块。'));
        scan.diagnostics.forEach((d) => console.log(`  ⚠ ${d}`));
        console.log(C.dim('  先跑 assit scan 看归因结果，多半是 repos.yaml 的 authors 没填对。'));
        return;
      }
      targets = targets.slice(0, Number(opts.maxModules));

      console.log(
        C.dim(`解读 ${targets.length} 个模块（visibility=${repo.visibility}，走任务路由 code_analysis）…`),
      );
      const explanations = [];
      for (const m of targets) {
        process.stdout.write(`  ${m.path} … `);
        const ex = await explainModule(scan, m, { db, maxFiles: Number(opts.maxFiles) });
        persistExplanation(db, repoId, ex);
        explanations.push(ex);
        console.log(
          `${ex.claims.length} 个候选要点，${ex.questions.length} 个追问题` +
            (ex.discarded.length ? C.yellow(`，丢弃 ${ex.discarded.length} 条无证据结论`) : '') +
            C.dim(` [${ex.provider}${ex.cacheHit ? ' 命中缓存' : ''}]`),
        );
      }

      const r = proposeClaims(scan, explanations, { force: Boolean(opts.force) });
      console.log('');
      console.log(`${C.green('候选主张')}   ${r.proposed} 条 → data/facts/claims/`);
      console.log(`${C.green('复核清单')}   ${r.worksheetPath}`);
      if (r.skipped.length > 0) {
        console.log('');
        console.log(C.yellow('跳过：'));
        r.skipped.forEach((s) => console.log(`  ${s.module}: ${s.reason}`));
      }
      console.log('');
      console.log(C.dim('  这些主张状态都是「待确认」，进不了最终 PDF。'));
      console.log(C.dim('  打开复核清单，回答上面的追问题，然后改 boundary / interview_details，'));
      console.log(C.dim('  最后把 verification_status 改成「已确认」并填 last_verified。'));
    } catch (e) {
      if (e instanceof PrivacyBlocked) {
        console.error(C.red(e.message));
        console.error('');
        console.error(C.dim('  这是设计如此：私有仓库的代码不走云端模型。'));
        console.error(C.dim('  装 Ollama 或 LM Studio、在里面下载一个模型，再用 `assit providers --use-local <ollama|lmstudio> --model <名字>` 选上它后重试。'));
        process.exit(2);
      }
      throw e;
    } finally {
      db.close();
    }
  });

program
  .command('ingest')
  .description('粘贴入库：零风险、覆盖一切平台（包括 BOSS），扩展做出来之前就能用')
  .option('--file <path>', 'JD 文本文件；不给则从 stdin 读')
  .option('--clipboard', '从剪贴板读（macOS pbpaste）', false)
  .option('--url <url>', '岗位链接，用来识别平台')
  .option('--company <name>', '公司名')
  .option('--title <title>', '职位名')
  .option('--city <city>', '城市')
  .option('--salary <raw>', '薪资原文，如 25-40K·15薪')
  .action((opts) => {
    let jdText = '';
    if (opts.clipboard) jdText = execFileSync('pbpaste', { encoding: 'utf8' });
    else if (opts.file) jdText = fs.readFileSync(path.resolve(opts.file), 'utf8');
    else jdText = fs.readFileSync(0, 'utf8');
    if (!jdText.trim()) throw new Error('JD 是空的');

    const db = openDb();
    try {
      // 技术词表的扩展来自 rubric 的 profile.stack，不是 claim tags。
      // claim tags 是自由文本，里面混着「高并发」「订单」这种业务概念；
      // 把它们当技术词会污染 JD 的要求列表，进而虚增分母、压低匹配分。
      // rubric stack 是你显式维护的一份「我的技术栈」，正好适合干这个。
      const extraTech = ucExtraTech();
      const posting = pastedPosting({
        url: opts.url, company: opts.company, title: opts.title,
        city: opts.city, salaryRaw: opts.salary, jdText,
      });
      const r = ingestPosting(db, posting, { extraTech });

      const label: Record<string, string> = {
        new_job: C.green('新岗位'),
        merged_into_existing: C.yellow('合并到已有岗位'),
        posting_updated: C.dim('挂牌已更新'),
        jd_changed: C.yellow('JD 有变更'),
        unchanged: C.dim('无变化'),
      };
      console.log(`${label[r.outcome]}  ${posting.company_name} · ${posting.title}`);
      console.log(C.dim(`  平台 ${posting.platform} · identity ${r.identityKey.slice(0, 12)}`));
      console.log(
        `  已披露 ${r.coverage.known}/${r.coverage.total} 个维度` +
          (r.jdVersions > 1 ? C.yellow(` · 这个岗位已有 ${r.jdVersions} 个 JD 版本`) : ''),
      );
      for (const [k, v] of Object.entries(r.attrs)) {
        const t = v as { value: unknown; confidence: string };
        const shown = t.confidence === 'unknown'
          ? C.dim('未披露')
          : Array.isArray(t.value) ? (t.value as string[]).join('、') : String(t.value);
        console.log(`    ${k.padEnd(16)} ${shown}`);
      }
      r.notes.forEach((n) => console.log(C.yellow(`  ⚠ ${n}`)));
      console.log('');
      console.log(C.dim('  下一步：assit score'));
    } finally {
      db.close();
    }
  });

program
  .command('reparse')
  .description('用当前解析器重算已入库岗位的三态字段（改了解析器之后跑）')
  .option('--job <id>', '只重算一个')
  .action((opts) => {
    const db = openDb();
    try {
      const r = ucIngest.reparse(db, { jobId: opts.job });
      console.log(`扫描 ${r.scanned} 个 · ${C.green(`更新 ${r.changed}`)}` +
        (r.noJd > 0 ? C.yellow(` · ${r.noJd} 个没有 JD 存档，已跳过`) : ''));
      if (r.changed > 0) console.log(C.dim('  三态字段变了，分数需要重算：assit score --force'));
    } finally {
      db.close();
    }
  });

program
  .command('score')
  .description('给岗位池打分：硬门槛 → 加权 rubric → 封顶，产出可解释 trace')
  .option('--rubric <name>', '用哪个 rubric 文件')
  .option('--force', '重算已有分数', false)
  .option('--job <id>', '只打这一个')
  .option('--top <n>', '列出前几个', '20')
  .action((opts) => {
    const db = openDb();
    try {
      const run = ucIngest.scoreAll(db, {
        force: Boolean(opts.force), jobId: opts.job, rubricName: opts.rubric,
      });
      const scored = run.scored;
      if (scored.length === 0) {
        console.log('岗位池是空的。先 `assit ingest` 粘一个进来。');
        return;
      }
      console.log(
        C.dim(`rubric ${path.basename(run.rubricFile)}@${run.rubricVersion} · profile ${run.profileVersion}`),
      );
      console.log('');
      console.log(C.bold(' 分数  覆盖   公司 · 职位'));
      for (const s of scored.slice(0, Number(opts.top))) {
        const t = s.trace;
        const gap = t.hard_gaps.length > 0 ? C.red(' ⚑') : '  ';
        const low = t.coverage < 0.5 ? C.yellow(`${(t.coverage * 100).toFixed(0)}%`) : `${(t.coverage * 100).toFixed(0)}%`;
        console.log(
          `${String(t.final_score).padStart(4)}${gap} ${low.padStart(5)}   ` +
            `${s.company} · ${s.title}` + C.dim(`  ${s.salaryRaw ?? '薪资未披露'}`),
        );
        if (t.capped_by) console.log(C.yellow(`        被「${t.capped_by}」封顶（原始分 ${t.raw_score}）`));
        else if (t.caps.length) console.log(C.dim(`        触发规则：${t.caps.join('、')}（未影响分数）`));
        if (t.hard_gaps.length) console.log(C.red(`        硬缺口：${t.hard_gaps.join('；')}`));
        if (t.injection_flags.length) {
          console.log(C.red(`        ⚠ JD 里检出可疑指令性文本：${t.injection_flags.join(' / ')}（已打标，未改分数）`));
        }
      }
      console.log('');
      console.log(C.dim('  ⚑ = 有硬门槛未过（不淘汰，只沉底 —— JD 门槛常常虚标）'));
      console.log(C.dim('  覆盖率低不代表岗位差，代表你看不清它。用 assit why <job-id> 看逐项证据。'));
    } finally {
      db.close();
    }
  });

program
  .command('why')
  .description('展开一个岗位的完整打分证据')
  .argument('<jobId>')
  .action((jobId: string) => {
    const db = openDb();
    try {
      const s = ucJobs.explain(db, jobId);
      const t = s.trace;
      console.log(C.bold(`${s.company} · ${s.title}`) + C.dim(`  ${s.city ?? ''} ${s.salaryRaw ?? ''}`));
      console.log('');
      console.log(`原始分 ${t.raw_score} → 最终分 ${C.bold(String(t.final_score))}` +
        (t.capped_by ? C.yellow(`（被「${t.capped_by}」封顶）`) : ''));
      if (t.caps.length) {
        const idle = t.caps.filter((c) => c !== t.capped_by);
        if (idle.length) {
          console.log(C.dim(`触发但未影响分数的规则：${idle.join('、')}` +
            '  —— 条件确实成立，只是分数本来就更低'));
        }
      }
      console.log(C.dim(`覆盖 ${(t.coverage * 100).toFixed(0)}% · rubric@${t.rubric_version} · profile ${t.profile_version}`));
      console.log('');
      for (const [dim, c] of Object.entries(t.components)) {
        console.log(`  ${C.green(dim.padEnd(12))} ${String(c.score).padStart(3)}/${c.max_score}  ${c.evidence}`);
        if (c.jd_quote) console.log(C.dim(`               JD 原文：「${c.jd_quote}」`));
      }
      for (const d of t.unknown_dims) {
        console.log(`  ${C.dim(d.padEnd(12))}   — ${C.dim('未披露，不计入分母')}`);
      }
      for (const d of t.na_dims ?? []) {
        console.log(`  ${C.dim(d.padEnd(12))}   — ${C.dim('你没填，这一维不参与打分')}`);
      }
      if (t.gates.length) {
        console.log('');
        console.log(C.bold('  硬门槛'));
        for (const g of t.gates) {
          const mark = g.status === 'pass' ? C.green('✓') : g.status === 'fail' ? C.red('✗') : C.dim('?');
          console.log(`  ${mark} ${g.key.padEnd(14)} ${g.detail}`);
        }
      }
      if (t.injection_flags.length) {
        console.log('');
        console.log(C.red(`  ⚠ 可疑指令性文本：${t.injection_flags.join(' / ')}`));
        console.log(C.dim('    已打标但未改分数 —— 自动降分反而会被用来攻击竞品岗位的排序。'));
      }
    } finally {
      db.close();
    }
  });

program
  .command('ignore')
  .description('忽略一个岗位并记下原因（原因会被 rubric-review 消费）')
  .argument('<jobId>')
  .requiredOption('--reason <枚举>', `为什么不投：${IgnoreReason.options.join(' / ')}`)
  .option('--note <text>', '具体情况。原因要能归类，个案细节写这里')
  .action((jobId: string, opts) => {
    const db = openDb();
    try {
      ucJobs.ignore(db, { jobId, reason: opts.reason, note: opts.note });
      console.log(`已忽略 ${jobId}：${opts.reason}${opts.note ? `（${opts.note}）` : ''}`);
      console.log(C.dim('  每周跑一次 assit rubric-review，看你的 rubric 和真实偏好差在哪。'));
    } finally {
      db.close();
    }
  });

program
  .command('rubric-review')
  .description('每周复盘：高分被忽略 / 低分被投递的岗位，指出 rubric 的偏差')
  .option('--high <n>', '「高分」阈值', '75')
  .option('--low <n>', '「低分」阈值', '55')
  .action((opts) => {
    const db = openDb();
    try {
      const r = ucJobs.review(db, {
        highThreshold: Number(opts.high), lowThreshold: Number(opts.low),
      });
      console.log(C.bold(`高分（≥${opts.high}）却被你忽略的岗位`));
      if (r.highScoreIgnored.length === 0) console.log(C.dim('  （无）'));
      for (const x of r.highScoreIgnored) {
        console.log(`  ${String(x.score ?? '?').padStart(3)}  ${x.company} · ${x.title}`);
        console.log(C.dim(`       原因：${x.reason}`));
      }
      console.log('');
      console.log(C.bold(`低分（<${opts.low}）却被你投了的岗位`));
      if (r.lowScoreApplied.length === 0) console.log(C.dim('  （无）'));
      for (const x of r.lowScoreApplied) {
        console.log(`  ${String(x.score ?? '?').padStart(3)}  ${x.company} · ${x.title}`);
      }
      if (r.reasonClusters.length > 0) {
        console.log('');
        console.log(C.bold('忽略原因聚类'));
        for (const c of r.reasonClusters) {
          console.log(`  ${String(c.count).padStart(3)} 次  ${c.reason}` + C.dim(`  平均分 ${c.avgScore ?? '?'}`));
        }
      }
      console.log('');
      console.log(C.dim('  这两张表指出 rubric 和你真实偏好的偏差。'));
      console.log(C.dim('  改 data/facts/rubric/*.yaml 仍然由你手动做 —— 自动调参会把'));
      console.log(C.dim('  「这周心情不好多忽略了几个」固化成规则。改完 rubric_version 会变，自动触发重算。'));
    } finally {
      db.close();
    }
  });

program
  .command('collect')
  .description('从公开招聘接口采集岗位（无需登录、无封号风险）')
  .option('--source <id>', '只跑这一个源')
  .option('--limit <n>', '单源最多取多少条', '200')
  .option('--dry', '只抓不入库，看看格式对不对', false)
  .action(async (opts) => {
    const all = loadSources();
    if (all.length === 0) {
      console.log('data/facts/sources.yaml 里没有采集源。');
      console.log(C.dim('  跑 `assit init` 会生成带注释的模板。'));
      console.log(C.dim('  国内平台（BOSS / 51job / 猎聘）要登录，不走这条通道 ——'));
      console.log(C.dim('  在扩展做出来之前用 `assit ingest` 手动粘贴，效果一样。'));
      return;
    }
    const targets = (opts.source ? all.filter((s) => s.id === opts.source) : all)
      .filter((s) => s.enabled);
    if (targets.length === 0) throw new Error(`没有启用的采集源匹配 ${opts.source ?? '(全部)'}`);

    const extraTech = ucExtraTech();

    const db = openDb();
    try {
      for (const src of targets) {
        process.stdout.write(`${src.id.padEnd(28)} `);
        if (opts.dry) {
          const r = await collect(src, { limit: Number(opts.limit) });
          console.log(`抓到 ${r.postings.length} 条（未入库）`);
          r.postings.slice(0, 3).forEach((p) =>
            console.log(C.dim(`    ${p.company_name} · ${p.title} · ${p.city ?? '?'}`)));
          r.rejected.slice(0, 3).forEach((x) => console.log(C.yellow(`    拒绝：${x.reason}`)));
          continue;
        }
        const r = await runSource(db, src, { limit: Number(opts.limit), extraTech });
        if (!r.ok) {
          // 单源失败不影响其他源 —— 采集器坏掉是常态不是意外
          console.log(C.red(`失败：${r.error}`));
          continue;
        }
        console.log(
          `${C.green('ok')} 抓 ${r.fetched} · 入库 ${r.ingested} · ${C.green(`新增 ${r.newJobs}`)}` +
            C.dim(` · ${r.durationMs}ms`),
        );
        if (r.rejected.length > 0) {
          console.log(C.yellow(`    ${r.rejected.length} 条被拒绝：${r.rejected[0]!.reason}`));
        }
      }
      console.log('');
      console.log(C.dim('  下一步：assit score'));
    } finally {
      db.close();
    }
  });

/**
 * `assit sources doctor`。
 *
 * 输出里刻意把「真采到了」和「只是主页能开」分成两栏显示 ——
 * 把后者当成前者，是这个功能最容易骗自己的地方。
 */
async function sourcesDoctor(opts: {
  only?: string;
  homepages?: boolean;
  write?: boolean;
}): Promise<void> {
  const entries = loadRegistry();
  if (entries.length === 0) {
    console.log('注册表是空的。');
    return;
  }
  const only = opts.only ? String(opts.only).split(',').map((x) => x.trim()) : undefined;

  // 用户在 sources.yaml 里怎么配的，doctor 就怎么打 —— 验的必须是他真实的采集路径。
  const overrides = new Map<string, { browserUa?: boolean }>();
  try {
    for (const src of loadSources()) {
      if (src.platform === 'api') overrides.set(src.id, { browserUa: src.browser_ua });
    }
  } catch {
    /* 没配 sources.yaml 也能 doctor，只是全用诚实 UA */
  }

  const results = await doctorRegistry(entries, {
    only,
    sourceOverrides: overrides,
    probeHomepages: opts.homepages !== false,
    onProgress: (done, total, cur) => {
      if (cur) process.stderr.write(`\r  探测 ${done + 1}/${total} ${cur.padEnd(16)}`);
      else process.stderr.write('\r'.padEnd(40) + '\r');
    },
  });

  const collect = results.filter((r) => r.kind === 'collect');
  const reach = results.filter((r) => r.kind === 'reachability');

  console.log(C.bold('真跑了一次采集'));
  if (collect.length === 0) console.log(C.dim('  （没有配了采集路径的条目）'));
  for (const r of collect) {
    const mark = r.ok ? C.green(' ✓') : r.status === 'needs_browser_ua' ? C.yellow(' !') : C.red(' ✗');
    console.log(`${mark}  ${r.id.padEnd(14)} ${String(r.ms + 'ms').padStart(7)}  ${r.detail}`);
  }

  if (reach.length > 0) {
    console.log('');
    console.log(C.bold('只探了主页') + C.dim('  —— 这说明不了能不能采到岗位'));
    const bad = reach.filter((r) => !r.ok);
    console.log(C.dim(`  ${reach.length - bad.length} 个主页正常`));
    for (const r of bad) console.log(`${C.red(' ✗')}  ${r.id.padEnd(14)} ${r.detail}`);
  }

  if (!opts.write) {
    console.log('');
    console.log(C.dim('  只是看看，没有写回。加 --write 把 status / verified_at 写进注册表。'));
    return;
  }
  const wrote = writeBackRegistry(results);
  const n = wrote.reduce((a, w) => a + w.updated.length, 0);
  console.log('');
  if (n === 0) {
    console.log('注册表没有需要改的。');
  } else {
    for (const w of wrote) {
      for (const u of w.updated) console.log(`${C.yellow('updated')} ${u.id}: ${u.from} → ${u.to}`);
    }
  }
  console.log(C.dim('  verified_at 只在**真采到岗位**时才更新 —— 主页能开不算验证过。'));
}

program
  .command('sources [action]')
  .description('采集源健康度（action=doctor 时逐条真打一次并回写注册表）')
  .option('--only <ids>', 'doctor：只查这几个，逗号分隔')
  .option('--no-homepages', 'doctor：跳过只能探主页的那些，快很多')
  .option('--write', 'doctor：把结果写回注册表', false)
  .action(async (action: string | undefined, opts: any) => {
    if (action === 'doctor') {
      await sourcesDoctor(opts);
      return;
    }
    if (action) throw new Error(`不认识的动作 ${action}。可用：doctor`);
    const all = loadSources();
    if (all.length === 0) { console.log('还没有配置采集源。'); return; }
    const db = openDb();
    try {
      const health = sourceHealth(db, all);
      console.log(C.bold('源                            平台        上次成功            连续失败  岗位数'));
      for (const h of health) {
        const fail = h.consecutiveFailures > 0
          ? C.red(String(h.consecutiveFailures).padStart(8))
          : C.dim('       0');
        const okAt = h.lastOkAt ?? C.dim('从未');
        console.log(
          `${h.sourceId.padEnd(29)} ${h.platform.padEnd(11)} ${String(okAt).padEnd(19)} ${fail}  ${String(h.totalJobs).padStart(6)}`,
        );
        if (h.lastError) console.log(C.red(`    最近错误：${h.lastError.slice(0, 120)}`));
      }
      console.log('');
      console.log(C.dim('  连续失败 ≥3 通常意味着对方改版了。别硬猜页面结构 —— 去看一眼再改采集器。'));
    } finally {
      db.close();
    }
  });

program
  .command('registry-sync')
  .description('从上游同步雇主注册表：拉取 → 显示 diff → 人工确认后才写入')
  .requiredOption('--repo <owner/name>', 'GitHub 仓库')
  .requiredOption('--commit <sha>', '**完整 40 位 commit sha**，不接受分支名')
  .option('--path <file>', '仓库内路径', 'vendor/employer-registry/cn.yaml')
  .option('--apply', '已经看过 diff，执行写入', false)
  .option('--include-edited', '连本地手改过的条目也覆盖（默认跳过）', false)
  .option('--only <ids>', '只应用这几个，逗号分隔')
  .action(async (opts) => {
    const src = { repo: opts.repo, commit: opts.commit, filePath: opts.path };
    const plan = await planRegistrySync(src, loadRegistry());

    console.log(C.dim(`上游 ${plan.url}`));
    console.log(`上游 ${plan.upstreamCount} 家 · 本地 ${plan.localCount} 家`);
    if (plan.changes.length === 0) {
      console.log(C.green('没有差异。'));
      return;
    }
    console.log('');
    for (const c of plan.changes) {
      const tag = c.kind === 'add' ? C.green('+ 新增') : c.kind === 'remove' ? C.dim('- 上游已无') : C.yellow('~ 变更');
      const note = c.locallyEdited && c.kind !== 'remove' ? C.dim('（本地手改过，默认跳过）') : '';
      console.log(`${tag} ${c.id} ${note}`);
      for (const f of c.fields) {
        console.log(C.dim(`      ${f.key}: ${JSON.stringify(f.from) ?? '—'} → ${JSON.stringify(f.to)}`));
      }
    }

    if (!opts.apply) {
      console.log('');
      console.log(C.bold('没有写入任何东西。'));
      console.log(C.dim('  注册表里存的是采集器接下来要去请求的 URL —— 被污染的条目会让采集器'));
      console.log(C.dim('  去打攻击者的服务器，抓回来的东西还会以可信来源的身份进池、进打分、进简历。'));
      console.log(C.dim('  所以这一步必须有人看。看完了加 --apply。'));
      return;
    }

    const entries = await fetchUpstreamEntries(src);
    const r = applyRegistrySync(plan, entries, {
      includeLocallyEdited: Boolean(opts.includeEdited),
      only: opts.only ? String(opts.only).split(',').map((x: string) => x.trim()) : undefined,
    });
    console.log('');
    console.log(`写入 ${path.relative(process.cwd(), r.file)}：新增 ${r.added.length}、更新 ${r.updated.length}、跳过 ${r.skipped.length}`);
    if (r.skipped.length > 0) {
      console.log(C.dim(`  跳过的是本地手改过的：${r.skipped.join('、')}　（要覆盖加 --include-edited）`));
    }
    console.log(C.dim('  上游条目一律标 unverified —— 别人说它能采，不等于你这里能采。'));
    console.log(C.dim('  跑一次 `assit sources doctor --write` 才会变成真实状态。'));
  });

program
  .command('registry')
  .description('雇主注册表：哪家公司该走哪条采集通道')
  .option('--status <s>', '只看这个状态（ok / needs_cdp / unverified / ...）')
  .option('--emit-sources', '把能直接采的那些打印成 sources.yaml 片段', false)
  .option('--keywords <list>', '生成片段时带上的关键词，逗号分隔', '')
  .action((opts) => {
    const all = loadRegistry();
    if (all.length === 0) {
      console.log(`${paths.registry} 下没有注册表文件。`);
      return;
    }

    if (opts.emitSources) {
      const kws = String(opts.keywords).split(',').map((x) => x.trim()).filter(Boolean);
      const snippet = registryToSourcesYaml(all, { keywords: kws });
      if (!snippet) {
        console.log(C.yellow('注册表里还没有「能直接采」的条目。'));
        console.log(C.dim('  unverified 的那些要先试通了才会出现在这里 —— 没试过就是没试过。'));
        return;
      }
      console.log(C.dim('# 粘进 data/facts/sources.yaml 的 sources: 下面。'));
      console.log(C.dim('# 刻意不直接写文件：采哪几家是你的订阅，不该由注册表替你决定。'));
      console.log(snippet);
      return;
    }

    const rows = opts.status ? all.filter((e) => e.status === opts.status) : all;
    const mark: Record<string, string> = {
      ok: C.green('ok'),
      needs_browser_ua: C.yellow('需开 UA'),
      needs_cdp: C.yellow('待通道B'),
      unverified: C.dim('未验证'),
      broken: C.red('已坏'),
    };
    for (const e of rows) {
      const via = e.channel === 'api' ? `api:${e.adapter}` : e.ats ? `ats:${e.ats.kind}` : e.channel;
      console.log(
        `${e.id.padEnd(14)} ${(mark[e.status] ?? e.status).padEnd(18)} ${via.padEnd(14)} ` +
          `${C.dim(e.verified_at ?? '—')}  ${e.name}`,
      );
      if (e.note) console.log(C.dim(`               ${e.note}`));
    }

    const st = registryStats(all);
    console.log('');
    console.log(
      `共 ${st.total} 家：` +
        Object.entries(st.byStatus).map(([k, v]) => `${k} ${v}`).join('　') +
        `　${C.dim(`${st.stale} 家超过 90 天没验证`)}`,
    );
    console.log(C.dim('  「未验证」不是缺陷，是诚实 —— 没试过的路径就不该写成能走。'));
    console.log(C.dim('  下一步：assit registry --emit-sources'));
  });

program
  .command('recordings')
  .description('面试录音：导入、清单与保留期。这个工具不录音，只处理你自己录好的文件')
  .option('--import <file>', '导入一份录音（原文件不会被改动）')
  .option('--label <name>', '这一场叫什么。不填就用文件名')
  .option('--job <id>', '关联到哪个岗位')
  .option('--prune', '立即执行过期清理', false)
  .option('--delete <id>', '删掉某一份的音频（记录行保留）')
  .action((opts) => {
    const db = openDb();
    try {
      if (opts.import) {
        const r = importRecording(db, {
          file: opts.import,
          label: opts.label,
          jobId: opts.job ?? null,
          consentConfirmedAt: new Date().toISOString(),
        });
        console.log(C.green(`已存档 ${r.id}`) + C.dim(`  ${(r.bytes / 1048576).toFixed(1)}MB`));
        if (r.durationSec > 0) console.log(C.dim(`时长 ${Math.round(r.durationSec)} 秒`));
        if (r.note) console.log(C.yellow(r.note));
        if (r.deduped) console.log(C.dim('这份之前导过，指向同一份存档'));
        if (!r.needsConversion) console.log(C.dim(`下一步：assit transcribe ${r.id}`));
        return;
      }

      if (opts.delete) {
        const ok = deleteRecordingAudio(db, opts.delete);
        console.log(ok ? C.green('音频已删，记录行保留') : C.yellow('没有找到可删的音频'));
        return;
      }
      if (opts.prune) {
        const r = pruneRecordings(db);
        console.log(`清理 ${r.purged.length} 份过期音频，跳过 ${r.keptByFlag} 份已标保留`);
        return;
      }

      const rows = listRecordings(db);
      if (rows.length === 0) {
        console.log('还没有录音。');
        console.log(C.dim('  录制在桌面端：pnpm desktop → 面试录音。'));
        console.log(C.dim('  CLI 录不了 —— 采集用的是浏览器的音频 API，不是 Node 能做的事。'));
        return;
      }
      console.log(C.bold('开始时间            时长      大小      状态      名称'));
      for (const r of rows) {
        const dur = `${String(Math.floor(r.durationSec / 60)).padStart(2, '0')}:${String(Math.floor(r.durationSec % 60)).padStart(2, '0')}`;
        const size = r.bytes > 1 << 20 ? `${(r.bytes / (1 << 20)).toFixed(1)}MB` : `${Math.round(r.bytes / 1024)}KB`;
        const state = !r.fileExists ? C.dim('音频已删') : r.keep ? C.green('永久保留') : `到期 ${r.purgeAfter?.slice(5, 10) ?? '—'}`;
        console.log(
          `${r.startedAt.slice(0, 16).replace('T', ' ')}  ${dur.padStart(6)}  ${size.padStart(8)}  ${state.padEnd(9)} ${r.label}`,
        );
        if (r.error) console.log(C.yellow(`    ${r.error}`));
      }
      console.log('');
      console.log(C.dim('  音频默认 30 天后自动删，记录行永远保留 —— 行里不含音频内容，'));
      console.log(C.dim('  但「哪天、哪个岗位、录了多久」正是复盘时唯一还需要的东西。'));
    } finally {
      db.close();
    }
  });

program
  .command('apply <postingId>')
  .description('记录一次投递：四份内容寻址快照 + 去重 + 冷却检查')
  .option('--resume <pdf>', '实际发出去的那个 PDF 路径')
  .option('--version <id>', '这次用的是哪一版简历（assit versions list 看）')
  .option('--channel <c>', 'chat / form / email / external', 'chat')
  .option('--greeting <text>', '实际发出的话术')
  .option('--confirm', '我已经真的投出去了，记录它', false)
  .option('--override-cooldown', '冷却期内仍要投（换了部门之类）', false)
  .action((postingId, opts) => {
    const db = openDb();
    try {
      const pre = preflight(db, { jobId: '', postingId });
      console.log(C.bold(`${pre.company} · ${pre.title}`));
      console.log(`  职能 ${pre.roleFamily}　分数 ${pre.finalScore ?? '—'}　投递键 ${pre.applicationKey}`);
      if (pre.alreadyApplied) {
        console.log(C.red(`  这个挂牌已经投过：${pre.alreadyApplied.sentAt}（${pre.alreadyApplied.id}）`));
        return;
      }
      if (pre.cooldown.blocked) {
        console.log(C.yellow(`  ⚠ ${pre.cooldown.reason}`));
      }
      if (!pre.jdSha256) console.log(C.red('  没有 JD 存档 —— 投了也还原不出当时看到的 JD'));

      if (!opts.confirm) {
        console.log('');
        console.log(C.bold('没有记录任何东西。'));
        console.log(C.dim('  这个命令不会替你投递，它记录你已经投出去的那一次。'));
        console.log(C.dim('  真投完了再回来加 --confirm --resume <你实际发出的 PDF>。'));
        return;
      }
      if (!opts.resume) throw new Error('--confirm 必须同时给 --resume：没有快照的投递记录三个月后什么也还原不出来');

      const r = recordApplication(db, {
        postingId,
        channel: opts.channel,
        resumePdf: fs.readFileSync(opts.resume),
        greeting: opts.greeting,
        confirmedByUser: true,
        overrideCooldown: Boolean(opts.overrideCooldown),
        resumeVersionId: opts.version,
        // 授权主体由壳来填，不接受用户输入：一个能自己声明「我是人点的」
        // 的字段，等于没有这个字段
        approval: { actor: 'cli', gesture: `assit apply --confirm --resume ${path.basename(String(opts.resume))}` },
      });
      console.log('');
      console.log(`${C.green('recorded')} ${r.id}`);
      console.log(C.dim(`  授权 ${r.approvalId}`));
      r.snapshots.forEach((s2) => console.log(C.dim(`  ${s2.kind.padEnd(9)} ${s2.sha256.slice(0, 12)}`)));
    } finally {
      db.close();
    }
  });

program
  .command('applications')
  .description('投递管线与漏斗')
  .option('--funnel <dim>', 'score / channel / role')
  .option('--show <id>', '还原一条投递当时发出去的东西')
  .action((opts) => {
    const db = openDb();
    try {
      if (opts.show) {
        const s2 = applicationSnapshot(db, opts.show);
        console.log(C.bold('简历'), s2.resume ? `${s2.resume.length} 字节` : C.red('读不到了'));
        console.log(C.bold('话术'), s2.greeting ?? C.dim('—'));
        s2.forms.forEach((f) => console.log(C.bold('表单'), f.domain, JSON.stringify(f.data).slice(0, 200)));
        console.log(C.bold('当时的 JD'));
        console.log(C.dim((s2.jd ?? '(读不到了)').slice(0, 600)));
        return;
      }
      if (opts.funnel) {
        const rows = funnel(db, opts.funnel);
        if (rows.length === 0) { console.log('还没有投递记录。'); return; }
        console.log(C.bold('分组        投出   回复   面试   offer   回复率'));
        for (const b of rows) {
          const rate = b.replyRate === null
            ? C.dim('样本不足')
            : `${Math.round(b.replyRate * 100)}%`;
          console.log(
            `${b.label.padEnd(11)} ${String(b.sent).padStart(4)} ${String(b.replied).padStart(6)} ` +
              `${String(b.interviewed).padStart(6)} ${String(b.offered).padStart(7)}   ${rate}`,
          );
        }
        console.log('');
        console.log(C.dim('  样本 <5 不给比率：3 投 1 回不是 33%，是「还不知道」——'));
        console.log(C.dim('  而那个数字会让你真的据此改策略。'));
        return;
      }

      const rows = pipeline(db);
      if (rows.length === 0) {
        console.log('还没有投递记录。');
        console.log(C.dim('  投完一家之后：assit apply <postingId> --confirm --resume out/xxx.pdf'));
        return;
      }
      console.log(C.bold('投出时间        天前  分数  状态       公司 · 职位'));
      for (const r of rows) {
        const flag = r.unconfirmedEvents > 0 ? C.yellow(` ●${r.unconfirmedEvents}`) : '';
        console.log(
          `${r.sentAt.slice(0, 16).replace('T', ' ')}  ${String(r.daysSince).padStart(4)}  ` +
            `${String(r.finalScore ?? '—').padStart(4)}  ${r.status.padEnd(10)} ${r.company} · ${r.title}${flag}`,
        );
      }
      console.log('');
      console.log(C.dim('  ● = 有未确认的事件（邮件解析出来的要人点过才算数）'));
    } finally {
      db.close();
    }
  });

program
  .command('guard [action] [platform]')
  .description('平台访问闸门：预算、风控锁、首轮闸门（action=unlock 解锁 / bless 放行首轮 / revoke 退回首轮）')
  .option('--note <text>', '放行首轮时留一句：你看到的那一条对不对')
  .action((action: string | undefined, platform: string | undefined, o: { note?: string }) => {
    const db = openDb();
    try {
      if (action === 'unlock') {
        if (!platform) throw new Error('要解锁哪个平台？如 `assit guard unlock boss`（全局是 `*`）');
        clearLock(db, platform);
        console.log(`${C.green('unlocked')} ${platform}`);
        console.log(C.dim('  被风控过几次仍然记着 —— 那是要能查的。'));
        return;
      }
      if (action === 'bless') {
        if (!platform) throw new Error('要放行哪个平台的首轮？如 `assit guard bless boss`');
        const st = blessFirstRun(db, platform, o.note ?? '');
        console.log(`${C.green('首轮已放行')} ${platform}　${C.dim(st.clearedAt ?? '')}`);
        console.log(C.dim('  下次采集按正常节奏跑。随时可以 `assit guard revoke <平台>` 退回去。'));
        return;
      }
      if (action === 'revoke') {
        if (!platform) throw new Error('要退回哪个平台？如 `assit guard revoke boss`');
        revokeFirstRun(db, platform);
        console.log(`${C.yellow('已退回首轮闸门')} ${platform}`);
        console.log(C.dim('  换了账号、换了机器、隔了很久没跑，都值得重来一次。'));
        return;
      }
      if (action) throw new Error(`不认识的动作 ${action}。可用：unlock / bless / revoke`);

      // 全局锁（`*`）在命令行里要列出来 —— 它是「今天所有平台都停」的那把锁
      const board = ucGuard.board(db, { includeGlobal: true });
      if (board.length === 0) { console.log('还没有任何平台访问记录。'); return; }

      for (const st of board) {
        const p = st.platform;
        const head = p === '*' ? C.bold('（全局）') : C.bold(p);
        const lock = st.locked
          ? C.red(`已锁 · ${st.kind} · ${st.reason ?? ''}`)
          : st.hits > 0 ? C.dim(`未锁（历史命中 ${st.hits} 次）`) : C.dim('未锁');
        const fr = st.firstRun.pending
          ? p === '*'
            ? ''
            : C.yellow(`　首轮闸门未放行（已跑 ${st.firstRun.attempts} 次）`)
          : C.dim(`　首轮已放行 ${st.firstRun.clearedAt ?? ''}`);
        console.log(`${head}  今日 ${st.usedToday}/${st.dailyLimit}　${lock}${fr}`);
        for (const s2 of st.byStage) {
          console.log(C.dim(`    ${s2.stage.padEnd(8)} ${s2.used}${s2.limit !== null ? `/${s2.limit}` : ''}`));
        }
      }
      console.log('');
      console.log(C.dim('  锁是按平台的：BOSS 被限流说明不了 51job 的任何事。'));
      console.log(C.dim('  解锁要人来做，不会自动恢复 —— 平台刚告诉过你它注意到你了。'));
      console.log(
        C.dim('  首轮闸门：一个平台第一次只开 1 页、只收 1 条。看过那一条再 `assit guard bless <平台>`。'),
      );
    } finally {
      db.close();
    }
  });

program
  .command('bridge')
  .description('检查浏览器桥（通道 B 用它接管你自己已登录的 Chrome）')
  .action(async () => {
    const b = new AgentBrowserCliBridge();
    const h = await b.health();
    console.log(`${h.ok ? C.green(' ✓') : C.yellow(' ✗')}  ${b.name}  ${C.dim(h.detail)}`);
    if (!h.ok) {
      console.log('');
      console.log(C.dim('  桥装不上也不影响主流程：BOSS / 51job 用 `assit ingest` 手动粘贴，'));
      console.log(C.dim('  去重、解析、打分、投递记录，下游处理完全一样。'));
    }
  });

program
  .command('transcribe <recordingId>')
  .description('本机转写一份面试录音。云端转写只在桌面应用里逐份选、逐次确认，这里不提供')
  .option('--lang <l>', '语言', 'zh')
  .action(async (id, opts) => {
    const st = engineStatus();
    const e = st.engine;
    if (!e) {
      // 本机不在就说怎么装，不问「要不要试试云端」—— 云端不是本机的兜底
      console.log(C.yellow(st.hint.replace('点「下载系统转写模型」', '跑 `assit transcribe-engine --install`')));
      return;
    }
    console.log(C.dim(`引擎 ${st.label} · ${e.bin}${st.space ? ` · ${st.space}` : ''}`));
    if (st.hint) console.log(C.dim(st.hint));
    const db = openDb();
    try {
      const r = await transcribeRecording(db, id, { language: opts.lang });
      console.log(`${C.green('ok')} ${r.chars} 字 · ${r.segments} 段 · ${r.sha256.slice(0, 12)}`);
      console.log(C.dim('  音频 30 天后自动删，转写留着 —— 结构化文本不含声纹，却是复盘唯一需要的东西。'));
    } finally {
      db.close();
    }
  });

program
  .command('transcribe-engine')
  .description('看本机转写引擎的状态；--install 让系统下载它那个为长录音做的中文识别模型（macOS 26+，由系统管理）')
  .option('--install', '下载系统转写模型')
  .action(async (opts) => {
    let st = engineStatus();
    if (opts.install) {
      if (!st.canInstallSystemModel) {
        console.log(C.dim('系统转写模型不需要下载（已经装了，或者这台机器上没有这个模型）。'));
      } else {
        console.log(C.dim('让系统下载中文转写模型…（下的是 Apple 的模型，不碰任何录音）'));
        await installSystemModel();
        st = engineStatus();
      }
    }
    console.log(st.label ? `${C.green(' ✓')}  ${st.label}${st.space ? C.dim(`  ${st.space}`) : ''}` : C.yellow(' ✗  本机没有可用的转写引擎'));
    if (st.hint) console.log(C.dim(st.hint.replace('点「下载系统转写模型」', '跑 `assit transcribe-engine --install`')));
    if (st.engine && st.canInstallSystemModel) console.log(C.dim('  下载：assit transcribe-engine --install'));
  });

program
  .command('probe <claimId>')
  .description('项目深挖：按 claim 的真实 commit 出追问题（private/nda 只走本地模型）')
  .option('--repo <path>', '仓库本地路径')
  .option('--count <n>', '出几个问题', '4')
  .option('--session <label>', '把这些问题记进一个会话，之后可以逐个作答')
  .action(async (claimId, opts) => {
    const facts = loadFactsOrThrow();
    const claim = facts.claims.find((c) => c.id === claimId);
    if (!claim) throw new Error(`事实库里没有主张 ${claimId}`);
    const repo = opts.repo
      ?? loadReposOnly().repos.find((r) => r.full_name === claim.code_evidence?.repo)?.local_path;
    if (!repo) throw new Error('不知道仓库在哪。给 --repo，或者在 repos.yaml 里配上 local_path');

    const ctx = gatherProbeContext(claim, repo);
    console.log(C.dim(`${ctx.diffs.length} 个 commit · visibility=${ctx.visibility}`));
    const db = openDb();
    try {
      const qs = await generateProbes(ctx, { db, count: Number(opts.count) });
      if (qs.length === 0) {
        console.log(C.yellow('模型没出题（或者出的题都没有依据，被丢掉了）。'));
        return;
      }
      let sessionId: string | null = null;
      if (opts.session) {
        sessionId = startSession(db, { kind: 'mock', label: opts.session });
      }
      qs.forEach((q, i) => {
        console.log('');
        console.log(C.bold(`${i + 1}. ${q.question}`));
        console.log(C.dim(`   依据：${q.basis}`));
        if (sessionId) {
          const t = addTurn(db, { sessionId, question: q.question, claimId, questionBasis: q.basis });
          console.log(C.dim(`   ${t}`));
        }
      });
      if (sessionId) {
        console.log('');
        console.log(C.dim(`  作答：assit answer <turnId> --verdict solid|shaky|failed|skipped`));
      }
    } finally {
      db.close();
    }
  });

program
  .command('answer <turnId>')
  .description('记录一次作答与自评。**自评由你填，不是模型判的**')
  .requiredOption('--verdict <v>', 'solid | shaky | failed | skipped')
  .option('--text <t>', '你的回答')
  .action((turnId, opts) => {
    const ok = ['solid', 'shaky', 'failed', 'skipped'];
    if (!ok.includes(opts.verdict)) throw new Error(`verdict 只能是 ${ok.join(' / ')}`);
    const db = openDb();
    try {
      const fx = recordAnswer(db, { turnId, answer: opts.text ?? '', verdict: opts.verdict });
      if (fx.length === 0) {
        console.log(C.green('已记录。') + C.dim(' 没挂主张或跳过了，准备度没有变化。'));
        return;
      }
      // 自评只改准备度，账本一个字不动：讲不清不等于没做过
      console.log(C.yellow('准备度记下了：'));
      for (const f of fx) {
        console.log(`  ${f.claimId}　准备度：${f.from} → ${C.bold(f.to)}`);
        console.log(C.dim(`    ${f.reason}`));
      }
      console.log(C.dim('  账本没有改动。要改责任等级或核实状态，去桌面应用的主张账本写理由改。'));
    } finally {
      db.close();
    }
  });

program
  .command('prep <applicationId>')
  .description('备战包：按投递当时的材料准备，「当时」和「现在」分两栏打印。生成是你的动作，不会自动生成')
  .option('--new', '生成一版新的（材料没变时不会新建，会告诉你还是第几版）')
  .action((applicationId: string, opts: { new?: boolean }) => {
    const db = openDb();
    try {
      const v = opts.new ? createPrepPack(db, { applicationId }) : latestPrepPack(db, applicationId);
      if (!v) {
        console.log(C.yellow('这次投递还没有备战包。加 --new 生成一版。'));
        return;
      }
      const f = v.frozen;
      if (v.notice) console.log(C.dim(v.notice));
      console.log(C.bold(`备战包 · 第 ${v.revision} 版 / 共 ${v.revisions} 版 · 生成于 ${v.createdAt}`));
      if (v.schedule) console.log(C.dim(`为 ${v.schedule.round} · ${v.schedule.startAt}（${v.schedule.status}）`));

      console.log('');
      console.log(C.bold('── 投递当时 ──'));
      console.log(`${f.application.company} · ${f.application.title} · ${f.application.channel} · 投于 ${f.application.sentAt.slice(0, 10)}`);
      if (f.jd.stack.length) console.log(C.dim(`JD 要求的技术：${f.jd.stack.join('、')}`));
      for (const c of f.claims) {
        console.log(`  · ${c.wording ?? c.sourceFact}　${C.dim(`${c.level} · ${c.status}`)}`);
        if (c.boundary) console.log(C.dim(`    边界：${c.boundary}`));
      }
      if (f.score) {
        console.log(`评分 ${f.score.finalScore}` + (f.score.hardGaps.length ? C.yellow(`　硬缺口：${f.score.hardGaps.join('、')}`) : ''));
      }
      console.log(C.dim(`选了 ${f.questions.length} 道题：`));
      for (const q of f.questions) console.log(`  [${q.reason}] ${q.content}　${C.dim(q.because)}`);
      for (const m of f.missing) console.log(C.yellow(`  缺：${m}`));

      console.log('');
      console.log(C.bold('── 现在 ──'));
      const notReady = v.current.readiness.filter((r) => r.state === 'failed' || r.state === 'shaky');
      console.log(notReady.length
        ? C.yellow(`准备不足：${notReady.map((r) => r.claimId).join('、')}`)
        : C.dim('包里的主张没有准备不足的'));
      for (const c of v.current.corrections) {
        console.log(C.yellow(`  事实更正：${c.claimId} 的 ${c.field}：${c.from ?? '空'} → ${c.to ?? '空'}`));
      }
      if (v.current.weakNow.length) console.log(C.dim(`现在还没答上来的题 ${v.current.weakNow.length} 道`));
      if (v.current.jdChanged) console.log(C.yellow('这个挂牌后来又采到了一份不同的 JD'));
      if (v.current.staleReasons.length) {
        console.log(C.yellow('这个包还是按当时的材料。材料变了，要不要生成新版（--new）：'));
        for (const r of v.current.staleReasons) console.log(C.yellow(`  ${r}`));
      }
    } finally {
      db.close();
    }
  });

program
  .command('writeup <sessionId>')
  .description('把一场面试写成你自己的面经（逐答分析 + 成稿）')
  .option('--analyze', '先跑逐答分析（要调模型，按每轮主张的敏感级路由）')
  .option('--redo', '重新分析已经分析过的轮次')
  .option('--public', '额外生成一份可公开版本：非 public 的内容整轮挡掉')
  .action(async (sessionId: string, o: { analyze?: boolean; redo?: boolean; public?: boolean }) => {
    const db = openDb();
    try {
      if (o.analyze) {
        const r = await analyzeSession(db, sessionId, { redo: o.redo });
        console.log(`${C.green('分析完成')} ${r.analyzed.length} 轮`);
        // 跳过的要说出来。「怎么少了两道」必须有答案。
        for (const s2 of r.skipped) console.log(C.dim(`  跳过 ${s2.turnId}：${s2.reason}`));
      }

      const full = saveWriteup(db, sessionId);
      console.log(`${C.green('已写出')} ${C.dim(full.file)}`);
      console.log(C.dim(`  ${full.included} 轮`));
      if (full.maxVisibility !== 'public') {
        console.log(
          C.yellow(`  ⚠️ 里面有 ${full.maxVisibility} 级内容，不要直接发到牛客/脉脉。`),
        );
      }

      if (o.public) {
        const pub = saveWriteup(db, sessionId, { publicOnly: true });
        console.log(`${C.green('可公开版本')} ${C.dim(pub.file)}`);
        console.log(
          C.dim(`  保留 ${pub.included} 轮，挡下 ${pub.excluded} 轮。发出去之前自己再看一遍 —— 哪些算敏感，最终只有你知道。`),
        );
      }
    } finally {
      db.close();
    }
  });

program
  .command('drill-stats')
  .description('每条主张被追问的历史 —— 简历上哪几条你其实讲不清楚')
  .action(() => {
    const db = openDb();
    try {
      const rows = claimDrillStats(db);
      if (rows.length === 0) { console.log('事实库里还没有主张（或者还没 assit sync）。'); return; }
      console.log(C.bold('问过  答住  答砸  状态      等级              主张'));
      for (const r of rows) {
        const fail = r.failed > 0 ? C.red(String(r.failed).padStart(4)) : C.dim('   0');
        console.log(
          `${String(r.asked).padStart(4)} ${String(r.solid).padStart(5)} ${fail}  ` +
            `${r.status.padEnd(8)} ${r.level.padEnd(16)} ${r.fact.slice(0, 40)}`,
        );
      }
      console.log('');
      console.log(C.dim('  答砸最多的排最前 —— 那正是下一场最该准备的。'));
      console.log(C.dim('  「问过 0 次」的也值得注意：没被追问过的主张，可信度没有被验证过。'));
    } finally {
      db.close();
    }
  });

program
  .command('quiz')
  .description('今天该复习什么。真实面试答错的题排最前')
  .option('--limit <n>', '', '20')
  .option('--grade <spec>', '记一次评分：<questionId>:<0-5>')
  .action((opts) => {
    const db = openDb();
    try {
      if (opts.grade) {
        const [qid, g] = String(opts.grade).split(':');
        const grade = Number(g);
        if (!qid || Number.isNaN(grade) || grade < 0 || grade > 5) {
          throw new Error('格式是 --grade <questionId>:<0-5>');
        }
        const r = gradeQuestion(db, qid, grade as 0 | 1 | 2 | 3 | 4 | 5);
        console.log(`${C.green('ok')} 下次 ${r.dueInDays} 天后（${r.nextReviewAt.slice(0, 10)}）`);
        if (grade < 3) console.log(C.dim('  <3 算没答上来：重复次数归零，明天再来。'));
        return;
      }
      const rows = dueToday(db, Number(opts.limit), new Date(), seeking());
      if (rows.length === 0) {
        const b = drillBoard(db);
        console.log(b.total === 0 ? '题库是空的。' : C.green('今天没有到期的题。'));
        return;
      }
      for (const q of rows) {
        const cred = q.credibility === 'verified' ? C.green('[真题]')
          : q.credibility === 'secondhand' ? C.yellow('[二手]') : C.dim('[未核实]');
        console.log('');
        console.log(`${cred} ${C.bold(q.content)}`);
        console.log(C.dim(`  ${q.topic ?? '未分类'} · 来源 ${q.sourceRef} · 复习过 ${q.repetitions} 次`));
        console.log(C.dim(`  assit quiz --grade ${q.id}:<0-5>`));
      }
    } finally {
      db.close();
    }
  });

program
  .command('questions [action]')
  .description('题库：add 录入一道题，split 把整段面经拆成候选题（不自动入库）')
  .option('--content <c>', '题目')
  .option('--topic <t>', '主题')
  .option('--source-type <t>', 'web_scrape | manual | real_interview | claim_derived | official_doc', 'manual')
  .option('--source-ref <r>', '**必填**：URL、面经出处、或「2026-09-12 某某一面」')
  .option('--file <f>', 'split：面经原文文件')
  .action(async (action, opts) => {
    const db = openDb();
    try {
      if (action === 'add') {
        const r = addQuestion(db, {
          content: opts.content ?? '', topic: opts.topic,
          sourceType: opts.sourceType, sourceRef: opts.sourceRef ?? '',
        });
        console.log(r.created ? `${C.green('added')} ${r.id}`
          : r.upgraded ? `${C.yellow('已存在，可信度提升了')} ${r.id}`
          : `${C.dim('已存在，跳过')} ${r.id}`);
        return;
      }
      if (action === 'split') {
        if (!opts.file) throw new Error('--file 指向面经原文');
        if (!opts.sourceRef) throw new Error('--source-ref 必填：没有来源的题进了库就再也分不清');
        const text = fs.readFileSync(opts.file, 'utf8');
        const r = await complete(
          {
            task: 'question_answer',
            visibility: 'public',
            system: '把面经原文里的面试题逐条抽出来。只要题目，不要「面试官人很好」这类句子。'
              + '输出 JSON 数组：[{"content":"...","topic":"..."}]，不要别的。',
            prompt: text.slice(0, 12000),
          },
          { db },
        );
        const cands = parseSplitOutput(r.text);
        console.log(C.bold(`拆出 ${cands.length} 道候选题。**没有入库** —— 挑你要的逐条 add：`));
        cands.forEach((c, i) => {
          console.log('');
          console.log(`${i + 1}. ${c.content}`);
          console.log(C.dim(`   assit questions add --content ${JSON.stringify(c.content)} `
            + `--topic ${JSON.stringify(c.topic ?? '')} --source-type manual --source-ref ${JSON.stringify(opts.sourceRef)}`));
        });
        console.log('');
        console.log(C.dim('  不自动入库是故意的：模型会把「面试官人很好」也拆成一道题，'));
        console.log(C.dim('  而那种噪音进了库就很难清。'));
        return;
      }

      const b = drillBoard(db);
      console.log(`题库 ${b.total} 道 · 今天到期 ${b.dueNow} 道`);
      console.log(C.dim(`  可信度：${Object.entries(b.byCredibility).map(([k, v]) => `${k} ${v}`).join('　') || '—'}`));
      if (b.byTopic.length > 0) {
        console.log('');
        console.log(C.bold('主题        总数  到期'));
        for (const t of b.byTopic) {
          console.log(`${t.topic.padEnd(11)} ${String(t.total).padStart(4)} ${String(t.due).padStart(5)}`);
        }
      }
      if (b.weakest.length > 0) {
        console.log('');
        console.log(C.bold('错题本') + C.dim('（真实面试答错的排最前）'));
        for (const w of b.weakest.slice(0, 10)) {
          console.log(`  ${w.origin === 'real_interview' ? C.red('真题') : C.dim('刷题')} ${w.content.slice(0, 50)}`);
        }
      }
    } finally {
      db.close();
    }
  });

program
  .command('mail [action] [arg]')
  .description('邮箱：login 存凭据到系统钥匙串，scan 只读扫一遍并提议事件')
  .option('--host <h>', 'IMAP 主机，如 imap.qq.com')
  .option('--days <n>', 'scan：看最近几天', '7')
  .option('--apply', 'scan：把提议的事件写进 application_events（仍是**待确认**）', false)
  .action(async (action, arg, opts) => {
    if (action === 'login') {
      if (!arg) throw new Error('用法：assit mail login <邮箱>');
      if (detectBackend() === 'none') {
        console.log(C.red('找不到系统钥匙串。'));
        console.log(C.dim('  不会退化成明文文件 —— data/ 会被备份、同步到云盘、'));
        console.log(C.dim('  在你打包日志发给别人排查时一起出去。'));
        console.log(C.dim('  Linux：apt install libsecret-tools'));
        return;
      }
      const pw = await new Promise<string>((resolve) => {
        process.stdout.write('应用专用密码（不回显，直接粘贴后回车）：');
        const stdin = process.stdin;
        stdin.setRawMode?.(true);
        let buf = '';
        stdin.on('data', (d) => {
          const s2 = d.toString();
          if (s2 === '\r' || s2 === '\n') {
            stdin.setRawMode?.(false);
            stdin.pause();
            process.stdout.write('\n');
            resolve(buf);
          } else if (s2 === '\u0003') {
            process.exit(1);
          } else if (s2 === '\u007f') {
            buf = buf.slice(0, -1);
          } else {
            buf += s2;
          }
        });
      });
      setPassword(arg, pw);
      console.log(`${C.green('ok')} 已存入系统钥匙串（服务名 assit-interview）`);
      console.log(C.dim('  凭据不进 SQLite、不进配置文件、不进环境变量。'));
      console.log(C.dim(`  扫信：assit mail scan --host imap.xxx.com ${arg}`));
      return;
    }

    if (action === 'scan') {
      if (!arg) throw new Error('用法：assit mail scan --host <imap 主机> <邮箱>');
      if (!opts.host) throw new Error('--host 必填，如 imap.qq.com / imap.gmail.com');
      if (!getPassword(arg)) throw new Error(`钥匙串里没有 ${arg} 的密码。先跑 assit mail login ${arg}`);

      const db = openDb();
      try {
        const known = knownDomainsFromApplications(db);
        const r = await fetchRecent(
          { user: arg, host: opts.host },
          { since: new Date(Date.now() - Number(opts.days) * 86400000), knownDomains: known },
        );
        console.log(`扫过 ${r.seen} 封，白名单放行 ${r.kept} 封。`);
        const skipped = Object.entries(r.skippedReasons);
        if (skipped.length > 0) {
          console.log(C.dim('  被挡掉的（只留统计，正文一个字都没带出来）：'));
          skipped.forEach(([why, n]) => console.log(C.dim(`    ${n} 封 · ${why}`)));
        }
        if (r.kept === 0) return;

        console.log('');
        const proposals = proposeEvents(db, r.mails);
        for (const p of proposals) {
          console.log(C.bold(p.subject));
          console.log(C.dim(`  ${p.from} · ${p.date.slice(0, 10)}`));
          if (p.blocked) {
            console.log(C.dim(`  ${p.blocked}`));
          } else {
            console.log(
              `  → ${C.green(p.eventType ?? '')} @ ${p.company}` +
                (p.candidates > 1 ? C.yellow(`（同公司有 ${p.candidates} 条投递，挂在最近那条上）`) : ''),
            );
          }
        }
        console.log('');

        if (!opts.apply) {
          const writable = proposals.filter((p) => !p.blocked).length;
          console.log(C.dim(`  以上只是提议，还没写进库。要写：加 --apply（${writable} 条可写）`));
        } else {
          const res = applyEventProposals(db, proposals);
          console.log(`${C.green('已写入')} ${res.written} 条事件${res.ambiguous > 0 ? C.yellow(`（其中 ${res.ambiguous} 条挂载有歧义）`) : ''}`);
          for (const s2 of res.skipped) console.log(C.dim(`  跳过「${s2.subject.slice(0, 30)}」：${s2.reason}`));
        }
        console.log(C.dim('  写进去的事件一律**待确认**：不改投递状态、不进漏斗，'));
        console.log(C.dim('  要你在投递管线里点过才算数 —— 一封「很遗憾」可能是另一个岗位的。'));
      } finally {
        db.close();
      }
      return;
    }

    console.log('用法：assit mail login <邮箱> | assit mail scan --host <imap> <邮箱>');
    console.log(C.dim('  IMAP 只读：不标已读、不移动、不删除 —— 这是别人也在用的邮箱。'));
  });

program
  .command('event <action> [applicationId]')
  .description('投递事件：add 手动加一条，list 看某条投递的时间线，confirm 确认一条邮件提议')
  .option('--type <t>', `事件类型：${APPLICATION_EVENT_TYPES.join(' / ')}`)
  .option('--at <iso>', '发生时间，默认现在')
  .option('--detail <d>', '备注')
  .option('--pending', '加成待确认（默认是已确认 —— 你亲手打的就是确认）', false)
  .option('--id <n>', 'confirm：事件 id')
  .action((action: string, appId: string | undefined, o: any) => {
    const db = openDb();
    try {
      if (action === 'add') {
        if (!appId) throw new Error('用法：assit event add <投递ID> --type interview');
        if (!o.type) throw new Error(`--type 必填：${APPLICATION_EVENT_TYPES.join(' / ')}`);
        // 默认已确认。 邮件解析出来的东西要人点过才算数，
        // 但你在命令行里亲手敲下的这一条，敲下去本身就是那次确认。
        ucApply.addEvent(db, {
          applicationId: appId,
          type: o.type,
          occurredAt: o.at,
          detail: o.detail,
          confirmed: !o.pending,
        });
        console.log(`${C.green('已记录')} ${o.type}${o.pending ? C.dim('（待确认）') : ''}`);
        if (!o.pending) console.log(C.dim('  投递状态已跟着变。漏斗只统计已确认的事件。'));
        return;
      }

      if (action === 'list') {
        if (!appId) throw new Error('用法：assit event list <投递ID>');
        const rows = ucApply.listEvents(db, appId);
        if (rows.length === 0) { console.log('这条投递还没有事件。'); return; }
        for (const r of rows) {
          const mark = r.confirmed ? C.green('✓') : C.yellow('待确认');
          console.log(`${String(r.id).padStart(4)} ${r.occurredAt.slice(0, 16).replace('T', ' ')} ${C.bold(r.type)} ${mark} ${C.dim(r.source)}`);
          if (r.detail) for (const line of String(r.detail).split('\n')) console.log(C.dim(`      ${line}`));
        }
        return;
      }

      if (action === 'confirm') {
        if (!o.id) throw new Error('用法：assit event confirm --id <事件id>');
        const ev = ucApply.confirmEvent(db, Number(o.id));
        console.log(`${C.green('已确认')} ${ev.type} → 投递状态已更新`);
        return;
      }

      throw new Error(`不认识的动作 ${action}。可用：add / list / confirm`);
    } finally {
      db.close();
    }
  });

program
  .command('calendar <applicationId>')
  .description('为一场面试生成 .ics，带上这场该复习哪几条主张')
  .requiredOption('--at <iso>', '开始时间，如 2026-10-01T14:00:00+08:00')
  .option('--title <t>', '标题')
  .option('--minutes <n>', '时长', '60')
  .option('--location <l>', '地点或会议链接')
  .action((appId, opts) => {
    const db = openDb();
    try {
      const a = ucApply.brief(db, appId);
      const claims = claimsToReview(db, appId);
      const file = writeIcs([{
        uid: `${appId}@assit`,
        title: opts.title ?? `${a.company} · ${a.title} 面试`,
        startAt: new Date(opts.at).toISOString(),
        durationMin: Number(opts.minutes),
        location: opts.location,
        claimIds: claims,
        applicationId: appId,
      }]);
      console.log(`${C.green('ok')} ${path.relative(process.cwd(), file)}`);
      if (claims.length > 0) {
        console.log(C.dim(`  带上了 ${claims.length} 条要复习的主张：${claims.join('、')}`));
        console.log(C.dim('  提前一小时提醒 —— 那是复习它们的最后窗口。'));
      } else {
        console.log(C.dim('  没找到要复习的主张（这条投递还没关联简历版本，也还没答砸过什么）。'));
      }
      console.log(C.dim('  双击导入。刻意不用 osascript 直接写日历 —— 一个悄悄往你工作日历里'));
      console.log(C.dim('  塞条目的工具，第一次塞错地方你就再也不会信它。'));
    } finally {
      db.close();
    }
  });

program
  .command('link-data [dir]')
  .description('告诉打包后的桌面应用「我的数据在哪」（写一个指针文件，不搬动数据）')
  .action((dir) => {
    if (!dir) {
      const cur = readDataPointer();
      console.log(`当前数据目录：${paths.data}`);
      console.log(cur ? `指针文件：${userConfigFile()} → ${cur}` : C.dim(`没有指针文件（${userConfigFile()}）`));
      console.log('');
      console.log(C.dim('  打包后的应用 cwd 是 `/`，推不出任何仓库路径，所以需要这个指针。'));
      console.log(C.dim('  指向当前数据目录：assit link-data .'));
      return;
    }
    const target = dir === '.' ? paths.data : dir;
    const file = writeDataPointer(target);
    console.log(`${C.green('ok')} ${file}`);
    console.log(C.dim(`  → ${path.resolve(target.replace(/^~/, process.env.HOME ?? '~'))}`));
    console.log(C.dim('  数据一个字节都没动。删掉这个文件就回到默认位置。'));
  });

/**
 * 备份与恢复（plan S0.1）。
 *
 * 这两条命令的使用场景是「东西已经没了」，所以它们的表现要在那一刻站得住：
 *   - 备份不覆盖任何已有内容，恢复不删任何已有内容。
 *   - 恢复前逐个文件核 sha256，核不过就一个字节都不写。
 *   - 恢复完把「未来的许可」作废并逐条打印 —— 数据跟着备份走，授权不跟。
 */
/**
 * 从 Markdown 笔记导入。
 *
 * 两条链路分工不同：导题库是搬运（结构已经把答案写明白了，确定性解析，
 * 不让模型碰你的措辞），设计路线是判断（该按什么顺序学没写在文件里）。
 */
const importCmd = program.command('import').description('从 Markdown 导入题库或学习路线');

importCmd
  .command('questions <文件.md>')
  .description('把笔记里的条目导进题库')
  .option('--real', '这是我面到的真题（可信度升到「已核实」）', false)
  .option('--kind <类型>', 'concept | algorithm | coding', 'concept')
  .option('--yes', '直接导入。不带它只解析给你看', false)
  .action((file: string, opt: { real?: boolean; kind?: string; yes?: boolean }) => {
    const db = openDb();
    try {
      const abs = path.resolve(file);
      const r = parseMarkdownQuestions(db, abs);
      console.log(C.dim(`认出 ${r.questions.length} 条`));
      for (const s2 of r.skipped) console.log(C.dim(`  跳过 ${s2.count} 条：${s2.reason}`));
      for (const q of r.questions) {
        const topic = q.topic ? C.dim(`[${q.topic}] `) : '';
        console.log(`  ${String(q.line).padStart(4)}  ${topic}${q.content}${q.duplicate ? C.yellow('（库里已有）') : ''}`);
      }
      if (!opt.yes) {
        console.log('');
        console.log(C.bold('一条都没导入。'));
        console.log(C.dim('  看过之后加 --yes 真的导进去。'));
        return;
      }
      const out = importMarkdownQuestions(db, {
        file: abs, kind: opt.kind as never, fromRealInterview: opt.real,
      });
      console.log(`${C.green('ok')} 导入 ${out.added} 条，跳过重复 ${out.skippedDuplicates} 条`);
    } finally {
      db.close();
    }
  });

importCmd
  .command('track <文件.md>')
  .description('让模型把这份资料设计成一条学习路线')
  .requiredOption('--id <id>', '路线 id（小写字母、数字、连字符）')
  .requiredOption('--label <名字>', '显示名，如 TypeScript')
  .option('--stack <词...>', '对应 rubric 里勾的技术词')
  .action(async (file: string, opt: { id: string; label: string; stack?: string[] }) => {
    const r = await designTrackFromMarkdown({
      file: path.resolve(file), id: opt.id, label: opt.label, stackTerms: opt.stack,
    });
    console.log(`${C.green('ok')} ${r.file}`);
    console.log(C.dim(`  ${r.track.stages.length} 段 · 走 ${r.provider} · 从原文取到 ${r.readings} 个链接`));
    for (const st of r.track.stages) {
      console.log(`  ${st.title} ${C.dim(`（${st.points.length} 个知识点、${st.exercises.length} 个练习）`)}`);
    }
    if (r.dropped.length > 0) {
      console.log(C.yellow(`  丢掉 ${r.dropped.length} 条：${[...new Set(r.dropped.map((d) => d.reason))].join('、')}`));
    }
    console.log(C.dim('  链接只从原文里取 —— 模型写的链接不会被采纳。'));
    console.log(C.dim('  路线就是这个 JSON 文件，随时能改。'));
  });

/**
 * 简历初筛：这一版简历投这个岗，第一印象几分。
 *
 * 和 `assit score` 是两个问题：那个问「我该不该投」，这个问
 * 「他们会不会给我面试机会」。合成一个分数就再也分不清是岗位不合适、
 * 还是简历没讲清楚。
 */
program
  .command('screen <版本id>')
  .description('简历初筛：这一版投这个岗，第一印象几分')
  .option('--skeleton', '只要能数的部分，不调模型', false)
  .action(async (id: string, opt: { skeleton?: boolean }) => {
    const db = openDb();
    try {
      const r = await screenResume(db, {
        resumeVersionId: id, extraTech: ucExtraTech(), skeletonOnly: opt.skeleton,
      });
      const t = r.trace;
      console.log(`${C.bold(String(r.score))} ${C.dim('初筛印象')}${r.cached ? C.dim('（缓存）') : ''}`);
      console.log(C.dim('  这个分不影响岗位排序，也不改主张账本 —— 它是一次模拟的第一印象，不是事实。'));
      console.log('');
      if (t.missing_must.length > 0) {
        console.log(C.red(`JD 写死要求、简历里一个字没提：${t.missing_must.join('、')}`));
      }
      for (const [k, c] of Object.entries(t.components)) {
        const label = { must_coverage: 'JD 必需项', any_of_coverage: '任选其一',
                        quantified: '可量化成果', nice_bonus: '加分项' }[k] ?? k;
        console.log(`  ${label.padEnd(12)} ${String(c.score).padStart(3)} / ${c.max}   ${C.dim(c.detail)}`);
      }
      if (t.impression) {
        console.log('');
        console.log(C.dim(`点评来自 ${t.impression.model}`));
        for (const p of t.impression.probes) console.log(`  追问 第 ${p.bullet} 条：${p.question}`);
        if (t.impression.skimmed) console.log(`  易跳过：${t.impression.skimmed}`);
        if (t.impression.note) console.log(`  ${t.impression.note}`);
      } else if (!opt.skeleton) {
        console.log(C.dim('\n没有可用模型，所以只有能数的那部分。'));
      }
    } finally {
      db.close();
    }
  });

/**
 * 按招聘类型 + 难度扩展题库。
 *
 * 产出是提案，不直接入库：库里每道题都必须有来源，而模型生成的题
 * 来源就是模型。--accept 是你看过之后的确认动作。
 */
program
  .command('expand')
  .description('从已有的题往下扩展（按招聘类型 + 难度）')
  .option('--topic <name>', '只扩展这一块')
  .option('--seeking <档>', '实习 | 校招 | 社招。不传就用 rubric 里的')
  .option('--difficulty <档>', 'easy | medium | hard', 'medium')
  .option('--max <n>', '最多产出几条', '6')
  .option('--accept <序号...>', '把这几条收进题库（先不带它跑一次看看）')
  .action(async (opt: {
    topic?: string; seeking?: string; difficulty: string; max: string; accept?: string[];
  }) => {
    const db = openDb();
    try {
      const tier = (opt.seeking ?? seeking() ?? '社招') as '实习' | '校招' | '社招';
      const diff = opt.difficulty as 'easy' | 'medium' | 'hard';
      const r = await expandQuestions(db, {
        seeking: tier, difficulty: diff, topic: opt.topic, max: Number(opt.max),
      });
      console.log(C.dim(`基于 ${r.basedOn.length} 道已有的题 · 走 ${r.provider} · 敏感级 ${r.visibility}`));
      if (r.dropped.length > 0) {
        console.log(C.yellow(`校验丢掉 ${r.dropped.length} 条：${r.dropped.map((d) => d.reason).join('、')}`));
      }
      if (r.proposals.length === 0) {
        console.log(C.dim('这次没有可用的产出。换个难度再试一次。'));
        return;
      }
      r.proposals.forEach((p, i) => {
        console.log(`${C.bold(String(i + 1))}. ${p.content}${p.duplicate ? C.yellow('（库里已有）') : ''}`);
        console.log(C.dim(`   ${p.rationale}`));
        console.log(C.dim(`   扩展自：${p.fromContent}`));
      });

      if (!opt.accept?.length) {
        console.log('');
        console.log(C.bold('一道都没入库。'));
        console.log(C.dim('  看过之后用 --accept 1 3 把你认为这一档确实会问的收进来。'));
        console.log(C.dim('  收进来的题标为「未核实」，复习优先级低于你真面到的题。'));
        return;
      }
      let n = 0;
      for (const raw of opt.accept) {
        const i = Number(raw) - 1;
        const p = r.proposals[i];
        if (!p) { console.log(C.yellow(`跳过 ${raw}：没有这一条`)); continue; }
        acceptProposal(db, { content: p.content, fromId: p.fromId, seeking: tier, difficulty: diff });
        n += 1;
      }
      console.log(`${C.green('ok')} 收进题库 ${n} 道`);
    } finally {
      db.close();
    }
  });

/**
 * 简历版本与采用（plan S1.2）。
 *
 * 生成一版很便宜，所以 out/ 里躺着七八个文件名长得差不多的 PDF。
 * 「采用」把其中一版钉死成「要发给这家的那一份」，投递记录跟着指过去。
 */
const resumeVer = program.command('versions').description('简历版本：列出、采用、比对');

resumeVer
  .command('list')
  .description('列出简历版本')
  .option('--job <id>', '只看这个岗位的')
  .action((opt: { job?: string }) => {
    const db = openDb();
    try {
      const rows = listVersions(db, opt.job ? { jobId: opt.job } : {});
      if (rows.length === 0) {
        console.log(C.dim('还没有生成过简历。先跑 assit resume。'));
        return;
      }
      for (const v of rows) {
        const marks = [
          v.adoptedAt ? C.green('采用中') : '',
          v.sentCount > 0 ? C.dim(`投过 ${v.sentCount} 次`) : '',
          v.mode === 'draft' ? C.yellow('草稿') : '',
          v.staleReasons.length > 0 ? C.yellow(`引用的事实变了 ${v.staleReasons.length} 处`) : '',
        ].filter(Boolean);
        console.log(`${v.id}  ${v.createdAt.slice(0, 16).replace('T', ' ')}  ${v.label}  ${marks.join(' ')}`);
        for (const r of v.staleReasons) console.log(C.dim(`    ${r}`));
      }
    } finally {
      db.close();
    }
  });

resumeVer
  .command('adopt <版本id>')
  .description('采用这一版：记录投递时就用它')
  .action((id: string) => {
    const db = openDb();
    try {
      const v = adoptVersion(db, id);
      console.log(`${C.green('已采用')} ${v.label}`);
      if (v.staleReasons.length > 0) {
        console.log(C.yellow('  注意：这一版引用的事实在生成之后变过'));
        for (const r of v.staleReasons) console.log(C.dim(`    ${r}`));
      }
    } finally {
      db.close();
    }
  });

resumeVer
  .command('unadopt <版本id>')
  .description('取消采用（投出去过的取消不了）')
  .action((id: string) => {
    const db = openDb();
    try {
      unadoptVersion(db, id);
      console.log(C.green('已取消采用'));
    } finally {
      db.close();
    }
  });

resumeVer
  .command('diff <旧版> <新版>')
  .description('两版差在哪（按主张对齐，不按行号）')
  .action((a: string, b: string) => {
    const db = openDb();
    try {
      const d = diffVersions(db, a, b);
      if (!d.sameJd) {
        console.log(C.yellow('这两版针对的 JD 不是同一份，差异里混着「换了岗位」和「改了写法」两件事。'));
      }
      if (d.changeCount === 0) {
        console.log(C.dim('没有差异。'));
        return;
      }
      const label: Record<string, string> = {
        added: C.green('+ 新增'), removed: C.red('- 删掉'),
        changed: C.yellow('~ 改了'), moved: C.dim('↕ 挪位'),
      };
      for (const x of d.bullets) {
        if (x.kind === 'same') continue;
        console.log(`${label[x.kind]}  ${C.dim(x.claimId)}`);
        if (x.kind === 'moved') {
          console.log(C.dim(`    第 ${(x.beforeOrder ?? 0) + 1} 条 → 第 ${(x.afterOrder ?? 0) + 1} 条`));
          continue;
        }
        if (x.before) console.log(C.dim(`    - ${x.before}`));
        if (x.after) console.log(`    + ${x.after}`);
      }
      console.log(C.dim(`\n共 ${d.changeCount} 处不同`));
    } finally {
      db.close();
    }
  });

program
  .command('backup <目录>')
  .description('把数据一致地备份到一个空目录')
  .option('--with-audio', '连面试录音一起备份（默认不带：录音 30 天自动删，放进备份等于废掉那条策略）')
  .action(async (dir: string, opt: { withAudio?: boolean }) => {
    const db = openDb();
    try {
      const r = await createBackup(path.resolve(dir), { db, withAudio: opt.withAudio });
      const mb = (r.bytes / 1024 / 1024).toFixed(1);
      console.log(`${C.green('ok')} ${r.dest}`);
      console.log(C.dim(`  ${r.fileCount} 个文件，${mb} MB，schema ${r.manifest.schemaHead ?? '未知'}`));
      const c = r.manifest.counts;
      console.log(
        C.dim(`  主张 ${c.claims}、投递 ${c.applications}、题目 ${c.questions}、复习 ${c.reviews}、面试 ${c.sessions}、存档 ${c.artifacts}`),
      );
      for (const e of r.manifest.excluded) console.log(C.dim(`  没带上 ${e.what}：${e.why}`));
    } finally {
      db.close();
    }
  });

program
  .command('restore <备份目录>')
  .description('从一份备份恢复')
  .option('--to <目录>', '恢复到哪里。默认是当前的数据目录')
  .option('--force', '目标非空时先把它整个挪到旁边（不删）')
  .option('--check-only', '只核对这份备份，不动任何东西')
  .action((src: string, opt: { to?: string; force?: boolean; checkOnly?: boolean }) => {
    const from = path.resolve(src);
    const v = verifyBackup(from);
    console.log(C.dim(`  备份于 ${v.manifest.createdAt}，${Object.keys(v.manifest.files).length} 个文件`));
    if (v.extra.length > 0) console.log(C.yellow(`  ${v.extra.length} 个文件不在清单里，恢复时会跳过：${v.extra.slice(0, 3).join('、')}`));
    if (!v.ok) {
      if (v.missing.length) console.error(C.red(`  少了 ${v.missing.length} 个文件：${v.missing.slice(0, 5).join('、')}`));
      if (v.corrupt.length) console.error(C.red(`  内容对不上 ${v.corrupt.length} 个：${v.corrupt.slice(0, 5).join('、')}`));
      process.exit(1);
    }
    console.log(`${C.green('核对通过')}`);
    if (opt.checkOnly) return;

    const r = restoreBackup(from, path.resolve(opt.to ?? paths.data), { force: opt.force });
    console.log(`${C.green('ok')} ${r.dest}`);
    if (r.movedAside) console.log(C.dim(`  原来的目录挪到了 ${r.movedAside}`));
    for (const line of r.invalidated) console.log(C.yellow(`  ${line}`));
    console.log(C.dim('  API key 和 GitHub token 要重新填一次：它们在系统钥匙串里，不跟着备份走。'));
  });

program
  .command('doctor')
  .description('环境自检')
  .action(async () => {
    const rows: [string, boolean, string][] = [];
    rows.push(['事实库 data/facts/profile.yaml', fs.existsSync(paths.profile), paths.profile]);
    rows.push(['SQLite', fs.existsSync(paths.db), paths.db]);
    // rubric 坏掉的表现是「岗位都没有分数」，非常不像一个配置问题 ——
    // 所以它必须出现在自检里，而不是只在打分时抛一次异常。
    const rubricFindings = validateRubricFile();
    const rubricErr = rubricFindings.find((f) => f.severity === 'error');
    rows.push([
      '打分规则 rubric',
      !rubricErr,
      rubricErr ? `${rubricErr.file}：${rubricErr.message}` : (() => {
        const r = rubricOrNull();
        return r ? `${path.basename(r.file)}@${r.version}` : '未配置（岗位仍可入库，只是没有分数）';
      })(),
    ]);
    const chrome = findChrome();
    rows.push(['Chrome（PDF 渲染）', Boolean(chrome), chrome ?? '装一个，或设 CHROME_PATH']);
    // 「选了本机模型、而且它此刻开着」才算 ok。探到 Ollama 但没选模型不算 ——
    // 路由不会替你挑一个，所以对保密级内容来说它和没装一样
    let localOk = false;
    let localNote = '';
    try {
      const entries = readProviderConfig().providers;
      const reg = buildRegistry({ version: 1, providers: entries });
      for (const p of reg.values()) {
        if (p.spec.kind === 'local' && p.spec.model.trim() && (await p.isAvailable())) localOk = true;
      }
      if (!localOk) {
        const st = await localInferenceStatus({ version: 1, providers: entries });
        const up = st.engines.filter((e) => e.running);
        localNote = st.configured
          ? '选过本机模型，但它现在没开'
          : up.length > 0
            ? `检测到 ${up.map((e) => e.label).join(' / ')}，还没选模型：assit providers 看怎么选`
            : `没检测到 ${LOCAL_ENGINES.map((e) => e.label).join(' / ')}。没有它时，保密级的仓库和主张会被路由层拦下`;
      }
    } catch (e) {
      localNote = (e as Error).message;
    }
    rows.push(['本机推理（处理 nda 的唯一途径）', localOk, localOk ? 'ok' : localNote]);
    for (const [name, ok, note] of rows) {
      console.log(`${ok ? C.green(' ✓') : C.yellow(' ✗')}  ${name.padEnd(40)} ${C.dim(note)}`);
    }
    ensureDir(paths.data);
  });

program.parseAsync(process.argv).catch((e: Error) => {
  console.error(C.red(e.message));
  process.exit(1);
});
