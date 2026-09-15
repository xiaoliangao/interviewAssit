import { useEffect, useState } from 'react';
import { TemplatePicker } from './TemplatePicker.js';
import type {
  JobDetail, Preflight, ResumeResult, ResumeVersionRow, ScreenResult, VersionDiff,
} from '../../preload/index.js';

const DIM_LABEL: Record<string, string> = {
  core_stack: '技术栈',
  experience: '经验年限',
  salary: '薪资',
  location: '城市',
  schedule: '作息',
  company: '公司性质',
  education: '学历',
};

/**
 * 一个岗位的完整打分证据。
 *
 * 这一屏是整个岗位池存在的理由：分数本身没有意义，
 * 「凭什么是这个分」才有。每一项要么能指回 JD 原文，要么标明是算出来的。
 */
export function JobDrawer(props: { jobId: string; onClose: () => void }): JSX.Element {
  const [d, setD] = useState<JobDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showJd, setShowJd] = useState(false);
  const [applying, setApplying] = useState(false);
  const [pre, setPre] = useState<Preflight | null>(null);
  const [resumePath, setResumePath] = useState<string | null>(null);
  /** 记这次投递用的是哪一版。指回版本才能回答「简历里这句从哪条主张来的」 */
  const [resumeVersionId, setResumeVersionId] = useState<string | null>(null);
  const [greeting, setGreeting] = useState('');
  const [override, setOverride] = useState(false);
  const [applied, setApplied] = useState<string | null>(null);

  // 生成简历（plan-v2 A2）：整条主链路的最后一步。
  const [genOpen, setGenOpen] = useState(false);
  const [gen, setGen] = useState<ResumeResult | null>(null);
  const [genBusy, setGenBusy] = useState(false);
  const [genOpts, setGenOpts] = useState({ mode: 'final' as 'draft' | 'final', rewrite: false, targetRole: '', template: 'classic' });

  // 采用（plan S1.2）：生成很便宜，所以一个岗位下会躺着好几版。
  // 采用把其中一版钉死成「要发给这家的那一份」。
  const [adopted, setAdopted] = useState<ResumeVersionRow | null>(null);
  /** 简历初筛（resume/screen.ts）：这一版简历 × 这份 JD，和岗位分数是两个问题 */
  const [screen, setScreen] = useState<ScreenResult | null>(null);
  const [screening, setScreening] = useState(false);
  /** 界面内预览。看简历本来就是边看边改，不该每次都切去浏览器 */
  const [preview, setPreview] = useState<string | null>(null);
  const [versionsTick, setVersionsTick] = useState(0);

  /**
   * 在不在待投队列里（plan S1.3）。
   *
   * 「看到一个还不错的岗位」和「今天就投它」之间隔着一份还没生成的简历。
   * 没有这一层的后果是每天早上重新筛一遍池子 —— 而你昨天已经筛过了。
   */
  const [queued, setQueued] = useState(false);
  useEffect(() => {
    window.assit.queueList()
      .then((q) => setQueued(q.some((x) => x.jobId === props.jobId)))
      .catch(() => undefined);
  }, [props.jobId]);

  useEffect(() => {
    window.assit.resumeAdoptedFor(props.jobId).then(setAdopted).catch(() => setAdopted(null));
  }, [props.jobId, versionsTick]);

  useEffect(() => {
    window.assit.jobDetail(props.jobId).then(setD).catch((e: Error) => setError(e.message));
  }, [props.jobId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const t = d?.trace ?? null;

  return (
    <div className="drawer-backdrop" onClick={props.onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        {error && <p className="err">{error}</p>}
        {!d && !error && <p className="spin">读取中…</p>}

        {d && (
          <>
            <div className="row">
              <div style={{ flex: 1 }}>
                <h2>{d.title}</h2>
                <div className="muted">
                  {[d.company, d.city, d.salaryRaw ?? '薪资未披露'].filter(Boolean).join(' · ')}
                </div>
              </div>
              <button onClick={props.onClose}>关闭</button>
            </div>

            <p style={{ marginTop: 10 }}>
              {d.urls.map((u) => (
                <button key={u} style={{ marginRight: 6 }} onClick={() => void window.assit.openExternal(u)}>
                  在浏览器打开
                </button>
              ))}
              {!d.applied && !applying && d.postingId && (
                <button
                  className="primary"
                  onClick={() => {
                    setApplying(true);
                    window.assit.applyPreflight(d.postingId!).then(setPre).catch((e: Error) => setError(e.message));
                  }}
                >
                  我已投递
                </button>
              )}
              {d.applied && <span className="tag good">已投</span>}
              {!d.applied && (
                <button
                  style={{ marginLeft: 6 }}
                  title={queued ? '从待投队列里去掉' : '放进待投队列，投递页能看到'}
                  onClick={() => {
                    const p = queued
                      ? window.assit.queueRemove(props.jobId)
                      : window.assit.queueAdd(props.jobId);
                    p.then(() => setQueued(!queued)).catch((e: Error) => setError(e.message));
                  }}
                >
                  {queued ? '移出待投' : '加入待投'}
                </button>
              )}
              <button style={{ marginLeft: 6 }} onClick={() => setGenOpen((v) => !v)}>
                按这份 JD 生成简历
              </button>
            </p>

            {genOpen && (
              <div className="card">
                <h2>生成简历</h2>
                <p className="faint" style={{ marginTop: 0 }}>
                  按<b>存档的那份 JD</b> 从主张账本里选料。岗位会改 JD，而你投的是你看到的这份。
                </p>
                <TemplatePicker
                  value={genOpts.template}
                  onChange={(t) => setGenOpts({ ...genOpts, template: t })}
                />
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <select value={genOpts.mode}
                    onChange={(e) => setGenOpts({ ...genOpts, mode: e.target.value as 'draft' | 'final' })}>
                    <option value="final">最终稿（只用已确认的主张）</option>
                    <option value="draft">草稿（待确认的也进，带【待补】占位）</option>
                  </select>
                  <input style={{ width: 140 }} placeholder="目标职能（可空）"
                    value={genOpts.targetRole}
                    onChange={(e) => setGenOpts({ ...genOpts, targetRole: e.target.value })} />
                  <label className="chk">
                    <input type="checkbox" checked={genOpts.rewrite}
                      onChange={(e) => setGenOpts({ ...genOpts, rewrite: e.target.checked })} />
                    调模型改措辞
                  </label>
                  <button className="primary" disabled={genBusy}
                    onClick={() => {
                      setGenBusy(true); setError(null); setGen(null);
                      void window.assit
                        .resumeGenerate({
                          jobId: props.jobId,
                          mode: genOpts.mode,
                          rewrite: genOpts.rewrite,
                          targetRole: genOpts.targetRole || undefined,
                          template: genOpts.template || undefined,
                        })
                        .then(setGen)
                        .catch((e: Error) => setError(e.message))
                        .finally(() => setGenBusy(false));
                    }}>
                    {genBusy ? '生成中…' : '生成'}
                  </button>
                </div>
                <p className="faint" style={{ marginBottom: 0 }}>
                  改写<b>只动措辞</b>：账本写「参与」，简历里不会出现「主导」。
                </p>

                {gen && (
                  <div style={{ marginTop: 12 }}>
                    <div className="row">
                      <b>{gen.bullets.length} 条要点</b>
                      <button
                        className="primary"
                        onClick={() => {
                          if (preview) { setPreview(null); return; }
                          void window.assit
                            .resumePreview(gen.htmlPath)
                            .then(setPreview)
                            .catch((e: Error) => setError(e.message));
                        }}
                      >
                        {preview ? '收起预览' : '预览'}
                      </button>
                      {gen.pdfPath ? (
                        <button onClick={() => void window.assit.resumeOpen(gen.pdfPath!)}>
                          打开 PDF
                        </button>
                      ) : (
                        <span className="tag bad">PDF 没出来</span>
                      )}
                      <button onClick={() => void window.assit.resumeOpen(gen.htmlPath)}>打开 HTML</button>
                      <button onClick={() => void window.assit.resumeOpen(gen.mappingPath)}>
                        bullet ↔ 证据对照表
                      </button>
                      <button
                        disabled={screening}
                        title="站在筛简历的人那一侧看这一版：他们会不会给你面试机会"
                        onClick={() => {
                          setScreening(true); setError(null);
                          void window.assit
                            .resumeScreen(gen.resumeVersionId)
                            .then(setScreen)
                            .catch((e: Error) => setError(e.message))
                            .finally(() => setScreening(false));
                        }}
                      >
                        {screening ? '初筛中…' : '看初筛印象'}
                      </button>
                      {gen.pdfPath && (
                        <button
                          className={adopted?.id === gen.resumeVersionId ? '' : 'primary'}
                          disabled={adopted?.id === gen.resumeVersionId}
                          onClick={() => {
                            void window.assit
                              .resumeAdopt(gen.resumeVersionId)
                              .then((v) => { setAdopted(v); setVersionsTick((n) => n + 1); })
                              .catch((e: Error) => setError(e.message));
                          }}
                        >
                          {adopted?.id === gen.resumeVersionId ? '已采用' : '采用这一版'}
                        </button>
                      )}
                      {gen.pdfPath && !d.applied && d.postingId && (
                        <button onClick={() => {
                          // 不再让人去文件夹里翻：就用刚生成的这一份
                          setResumePath(gen.pdfPath!);
                          setResumeVersionId(gen.resumeVersionId);
                          setApplying(true);
                          window.assit.applyPreflight(d.postingId!).then(setPre)
                            .catch((e: Error) => setError(e.message));
                        }}>用这份记一次投递</button>
                      )}
                    </div>
                    {gen.pdfError && <p className="err">{gen.pdfError}</p>}
                    {preview && (
                      <div className="resume-preview">
                        {/* sandbox 留空 = 什么都不许：不跑脚本、不发请求、不导航。
                            这份 HTML 是我们自己拼的，但导入的模板是用户给的 CSS，
                            而「大概安全」不是一个该依赖的前提 */}
                        <iframe title="简历预览" sandbox="" srcDoc={preview} />
                      </div>
                    )}
                    {screen && <ScreenCard r={screen} />}
                    {/* 选了 LaTeX 却拿到 HTML 排版，必须说出来 ——
                        默默换一套排版，人会以为模板就长这样 */}
                    {gen.templateNote && <p className="err" style={{ fontSize: 12 }}>{gen.templateNote}</p>}
                    <table style={{ marginTop: 8 }}>
                      <thead><tr><th>段</th><th>要点</th><th>来自</th></tr></thead>
                      <tbody>
                        {gen.bullets.map((b) => (
                          <tr key={b.claimId} style={{ cursor: 'default' }}>
                            <td className="muted">{b.section}</td>
                            <td>{b.text}{b.rewritten && <span className="tag"> 已改写</span>}</td>
                            <td className="faint mono">{b.claimId}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {gen.rewriteSkipped.length > 0 && (
                      <p className="faint">
                        {gen.rewriteSkipped.length} 条改写被打回：
                        {gen.rewriteSkipped.map((x) => x.reason).join('；')}
                      </p>
                    )}
                    {gen.droppedMetrics.length > 0 && (
                      <p className="faint">
                        略过了还没核实的数字：{gen.droppedMetrics.map((x) => x.names.join('、')).join('；')}。
                        要用它们，先去主张里把「待补」改掉。
                      </p>
                    )}
                    {gen.violations.length > 0 && (
                      <div className="card warn">
                        {gen.violations.map((v, i) => <div key={i}>{v.message}</div>)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {applying && (
              <div className="card">
                <h2>记录这次投递</h2>
                {applied ? (
                  <>
                    <p><b>{applied}</b></p>
                    <p className="faint" style={{ marginBottom: 0 }}>
                      简历、JD、话术已经冻结。一个月后 HR 约面时，JD 多半已经改了。
                    </p>
                  </>
                ) : (
                  <>
                    <p className="faint" style={{ marginTop: 0 }}>
                      <b>不会替你投递</b>，只记录你已经投出去的那一次。
                    </p>
                    {pre?.alreadyApplied && (
                      <p className="err">这个岗位已经投过了（{pre.alreadyApplied.sentAt.slice(0, 10)}）。</p>
                    )}
                    {pre?.cooldown.blocked && (
                      <div className="card warn">
                        {pre.cooldown.reason}
                        <label className="chk" style={{ marginTop: 6 }}>
                          <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} />
                          还是要投（换了部门、换了方向都可能是对的，但这该是你想过之后的决定）
                        </label>
                      </div>
                    )}
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <button
                        onClick={() => {
                          void window.assit.pickFile({ title: '选择你实际发出去的那份简历', extensions: ['pdf'] })
                            .then((p) => p && setResumePath(p));
                        }}
                      >
                        {resumePath ? '换一份简历' : '选择实际发出的简历 PDF'}
                      </button>
                      <span className="faint">
                        {resumePath ? resumePath.split('/').pop() : '必选。没有快照的投递记录，三个月后什么也还原不出来'}
                      </span>
                    </div>
                    <textarea
                      rows={3}
                      style={{ width: '100%', marginTop: 8 }}
                      placeholder="实际发出的打招呼话术（可空）"
                      value={greeting}
                      onChange={(e) => setGreeting(e.target.value)}
                    />
                    <div className="row" style={{ marginTop: 8 }}>
                      <button
                        className="primary"
                        disabled={!resumePath || Boolean(pre?.alreadyApplied) || (pre?.cooldown.blocked && !override)}
                        onClick={() => {
                          void window.assit
                            .applyRecord({
                              postingId: d.postingId!,
                              channel: d.applyChannel ?? 'chat',
                              resumePath: resumePath!,
                              greeting: greeting || undefined,
                              overrideCooldown: override,
                              resumeVersionId: resumeVersionId ?? undefined,
                            })
                            .then((r) => setApplied(`已记录，冻结了 ${r.snapshots.length} 份快照`))
                            .catch((e: Error) => setError(e.message));
                        }}
                      >
                        确认已投递
                      </button>
                      <button onClick={() => { setApplying(false); setPre(null); }}>取消</button>
                    </div>
                  </>
                )}
              </div>
            )}

            <ResumeVersions
              jobId={props.jobId}
              adoptedId={adopted?.id ?? null}
              onChanged={() => setVersionsTick((n) => n + 1)}
            />

            {!t ? (
              <div className="card warn" style={{ marginTop: 14 }}>
                这个岗位还没有当前 rubric / profile 下的分数。回岗位池点「打分」。
              </div>
            ) : (
              <>
                <div className="card" style={{ marginTop: 14 }}>
                  <div className="row" style={{ alignItems: 'baseline' }}>
                    <span className="big">{t.final_score}</span>
                    <span className="muted">
                      原始分 {t.raw_score}
                      {t.capped_by && ` → 被「${t.capped_by}」封顶`}
                    </span>
                    <div className="spacer" />
                    <span className="faint mono">
                      覆盖 {Math.round(t.coverage * 100)}% · rubric@{t.rubric_version}
                      {/* 同一个岗位在实习档和社招档下分数不同是对的，
                          但看到分数的人得知道这是为什么 */}
                      {t.seeking && <> · 按<b>{t.seeking}</b>口径</>}
                      {t.seeking && t.tiered_weights === false && (
                        <span className="tag" title="rubric 里没写 weights_by_seeking，三档共用同一套权重">
                          权重未分档
                        </span>
                      )}
                    </span>
                  </div>

                  {t.caps.filter((c) => c !== t.capped_by).length > 0 && (
                    <p className="faint" style={{ marginBottom: 0 }}>
                      触发但未影响分数：{t.caps.filter((c) => c !== t.capped_by).join('、')}
                      　条件确实成立，只是分数本来就更低
                    </p>
                  )}
                </div>

                <div className="card">
                  <h2>逐项证据</h2>
                  {/* 「我 API 都没接，这分哪来的」是个会被问到的问题。
                      答案是它压根不调模型，但不说出来没人知道 */}
                  <p className="faint" style={{ marginTop: 0 }}>
                    这个分<b>不调模型</b>：JD 按规则解析，再和你 rubric 里的参数逐项比。
                    没接 API 也照样算得出来。每一项要么能指回 JD 原文，要么标明是算出来的。
                  </p>
                  {Object.entries(t.components).map(([dim, c]) => (
                    <div key={dim} className="comp">
                      <span className="name">{DIM_LABEL[dim] ?? dim}</span>
                      <span className="val">
                        {c.score}/{c.max_score}
                      </span>
                      <span>
                        {c.evidence}
                        {c.jd_quote ? (
                          <div className="quote">JD 原文：「{c.jd_quote}」</div>
                        ) : (
                          <div className="quote">算出来的，不是 JD 原文</div>
                        )}
                      </span>
                    </div>
                  ))}
                  {t.unknown_dims.map((dim) => (
                    <div key={dim} className="comp">
                      <span className="name faint">{DIM_LABEL[dim] ?? dim}</span>
                      <span className="val faint">—</span>
                      <span className="faint">未披露，不计入分母</span>
                    </div>
                  ))}
                  {(t.na_dims ?? []).map((dim) => (
                    <div key={dim} className="comp">
                      <span className="name faint">{DIM_LABEL[dim] ?? dim}</span>
                      <span className="val faint">—</span>
                      <span className="faint">
                        你没填{DIM_LABEL[dim] ?? dim}，这一维不参与打分
                        {dim === 'core_stack' && <>（在「简历 → 求职意向」里填）</>}
                      </span>
                    </div>
                  ))}
                </div>

                {t.gates.length > 0 && (
                  <div className="card">
                    <h2>硬门槛</h2>
                    <p className="faint" style={{ marginTop: 0 }}>
                      没过不淘汰，只沉底。JD 的门槛常常是虚标的。
                    </p>
                    {t.gates.map((g) => (
                      <div key={g.key} className="comp">
                        <span className="name">{g.key}</span>
                        <span className="val">
                          {g.status === 'pass' ? (
                            <span className="tag good">通过</span>
                          ) : g.status === 'fail' ? (
                            <span className="tag bad">未过</span>
                          ) : (
                            <span className="tag">未知</span>
                          )}
                        </span>
                        <span className="muted">{g.detail}</span>
                      </div>
                    ))}
                  </div>
                )}

                {t.injection_flags.length > 0 && (
                  <div className="card bad">
                    <h2>JD 里检出可疑指令性文本</h2>
                    <p className="mono">{t.injection_flags.join(' / ')}</p>
                    <p className="muted" style={{ marginBottom: 0 }}>
                      已打标，但<b>没有</b>改分数。自动降分反而会被用来攻击竞品岗位的排序。
                    </p>
                  </div>
                )}
              </>
            )}

            <div className="card">
              <h2>挂牌与 JD 版本</h2>
              {d.postings.map((p, i) => (
                <div key={i} className="comp">
                  <span className="name">{p.platform}</span>
                  <span className="val faint">{p.jdVersions} 版</span>
                  <span className="muted">
                    {p.collectedAt} · {p.collectedBy ?? '—'}
                  </span>
                </div>
              ))}
              {d.jdVersions > 1 && (
                <p className="faint" style={{ marginBottom: 0 }}>
                  这个岗位的 JD 改过 {d.jdVersions - 1} 次，每一版都存档了。改动本身是个信号。
                </p>
              )}
            </div>

            <div className="card">
              <div className="row">
                <h2 style={{ margin: 0 }}>JD 原文</h2>
                <span className="faint mono">{d.jdSha256?.slice(0, 12)}</span>
                <div className="spacer" />
                <button onClick={() => setShowJd((s) => !s)}>{showJd ? '收起' : '展开'}</button>
              </div>
              {showJd &&
                (d.jdText ? (
                  <div className="jd" style={{ marginTop: 10 }}>
                    {d.jdText}
                  </div>
                ) : (
                  <p className="faint" style={{ marginBottom: 0 }}>
                    存档读不到了（文件被删或路径变了）。分数仍然可查，因为它存的是 trace 不是原文。
                  </p>
                ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const DIFF_LABEL: Record<string, string> = {
  added: '新增', removed: '删掉', changed: '改了', moved: '挪了位置', same: '没变',
};

/**
 * 这个岗位下的所有简历版本（plan S1.2）。
 *
 * 存在的理由是「认错一份」这件事没有任何提示。生成一版很便宜，
 * 所以文件夹里躺着七八个 resume-xxx.pdf，文件名长得差不多；
 * 三个月后你复盘时看到的就是随手挑的那一份。
 *
 * 所以这一屏只回答三个问题：现在采用的是哪一版、哪些版本已经过期、
 * 以及两版之间到底差在哪。
 */
function ResumeVersions(props: {
  jobId: string;
  adoptedId: string | null;
  onChanged: () => void;
}): JSX.Element | null {
  const [rows, setRows] = useState<ResumeVersionRow[] | null>(null);
  const [diff, setDiff] = useState<VersionDiff | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    window.assit.resumeVersions(props.jobId).then(setRows).catch((e: Error) => setErr(e.message));
  }, [props.jobId, props.adoptedId]);

  if (!rows || rows.length === 0) return null;

  const act = (p: Promise<unknown>): void => {
    setErr(null);
    p.then(() => props.onChanged()).catch((e: Error) => setErr(e.message));
  };

  return (
    <div className="card">
      <div className="row">
        <h2 style={{ flex: 1, margin: 0 }}>这个岗位的简历版本</h2>
        <span className="muted">{rows.length} 版</span>
      </div>
      {err && <p className="err">{err}</p>}
      <table style={{ marginTop: 8 }}>
        <thead>
          <tr><th>生成于</th><th>模板</th><th className="num">要点</th><th>状态</th><th /></tr>
        </thead>
        <tbody>
          {rows.map((v, i) => (
            <tr key={v.id}>
              <td className="muted">{v.createdAt.slice(0, 16).replace('T', ' ')}</td>
              <td className="muted">{v.template ?? '—'}{v.mode === 'draft' && <span className="tag"> 草稿</span>}</td>
              <td className="num">{v.bulletCount}</td>
              <td>
                {v.adoptedAt && <span className="tag good">采用中</span>}
                {v.sentCount > 0 && <span className="tag"> 投过 {v.sentCount} 次</span>}
                {v.staleReasons.length > 0 && (
                  <span className="tag warn" title={v.staleReasons.join('\n')}>
                    引用的事实变了 {v.staleReasons.length} 处
                  </span>
                )}
              </td>
              <td className="right">
                {!v.adoptedAt && v.mode !== 'draft' && (
                  <button onClick={() => act(window.assit.resumeAdopt(v.id))}>采用</button>
                )}
                {v.adoptedAt && v.sentCount === 0 && (
                  <button onClick={() => act(window.assit.resumeUnadopt(v.id))}>取消采用</button>
                )}
                {i + 1 < rows.length && (
                  <button
                    title="和下面那一版比"
                    onClick={() => {
                      setErr(null);
                      window.assit.resumeDiff(rows[i + 1]!.id, v.id)
                        .then(setDiff).catch((e: Error) => setErr(e.message));
                    }}
                  >
                    对比上一版
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* 失效理由摊开写。折在 title 里只有鼠标停上去才看得到，
          而「这一版还能不能投」是要一眼看见的 */}
      {rows.some((v) => v.staleReasons.length > 0) && (
        <div style={{ marginTop: 8 }}>
          {rows.filter((v) => v.staleReasons.length > 0).map((v) => (
            <p key={v.id} className="faint" style={{ margin: '2px 0' }}>
              {v.createdAt.slice(5, 10)} 那版：{v.staleReasons.join('；')}
            </p>
          ))}
          <p className="faint" style={{ marginBottom: 0 }}>
            已经投出去的那几版不受影响，它们记的是当时真的发出去的内容。
          </p>
        </div>
      )}

      {diff && (
        <div style={{ marginTop: 12 }}>
          <div className="row">
            <h3 className="glabel" style={{ flex: 1, margin: 0 }}>
              {diff.a.createdAt.slice(5, 16).replace('T', ' ')} → {diff.b.createdAt.slice(5, 16).replace('T', ' ')}
              　{diff.changeCount === 0 ? '没有差异' : `${diff.changeCount} 处不同`}
            </h3>
            <button onClick={() => setDiff(null)}>收起</button>
          </div>
          {!diff.sameJd && (
            <p className="err" style={{ fontSize: 12 }}>
              这两版针对的 JD 不是同一份，差异里混着「换了岗位」和「改了写法」两件事。
            </p>
          )}
          <table>
            <thead><tr><th>主张</th><th>变化</th><th>内容</th></tr></thead>
            <tbody>
              {diff.bullets.filter((b) => b.kind !== 'same').map((b) => (
                <tr key={`${b.claimId}-${b.kind}`}>
                  <td className="mono muted">{b.claimId}</td>
                  <td>{DIFF_LABEL[b.kind]}</td>
                  <td>
                    {b.before && b.kind !== 'moved' && (
                      <div className="faint" style={{ textDecoration: b.after ? 'line-through' : undefined }}>
                        {b.before}
                      </div>
                    )}
                    {b.after && <div>{b.after}</div>}
                    {b.kind === 'moved' && (
                      <div className="faint">第 {(b.beforeOrder ?? 0) + 1} 条 → 第 {(b.afterOrder ?? 0) + 1} 条</div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * 简历初筛的结果（resume/screen.ts）。
 *
 * 这一块和上面那个岗位分数刻意长得不一样，因为它们回答的不是同一个问题：
 * 上面是「我该不该投」，这里是「他们会不会给我面试机会」。
 * 长得像会让人把两个数字当成同一个东西的两次测量。
 */
function ScreenCard(props: { r: ScreenResult }): JSX.Element {
  const { score, trace } = props.r;
  const tone = score >= 75 ? 'good' : score >= 55 ? 'warn' : 'bad';
  return (
    <div className={`card ${tone}`} style={{ marginTop: 10 }}>
      <div className="row" style={{ alignItems: 'baseline' }}>
        <span className="big">{score}</span>
        <span className="muted">初筛印象</span>
        <span className="spacer" />
        <span className="faint">
          {trace.impression ? `点评来自 ${trace.impression.model}` : '只有可数的部分'}
        </span>
      </div>
      <p className="faint" style={{ marginTop: 0 }}>
        站在筛简历那一侧看这一版。<b>这个分不影响岗位排序</b>，也不会改主张账本 ——
        它是一次模拟的第一印象，不是事实。
      </p>

      {trace.missing_must.length > 0 && (
        <p className="err" style={{ marginBottom: 4 }}>
          JD 写死要求、而简历里<b>一个字都没提</b>的：{trace.missing_must.join('、')}
        </p>
      )}

      <table style={{ marginTop: 6 }}>
        <tbody>
          {Object.entries(trace.components).map(([k, c]) => (
            <tr key={k}>
              <td className="flabel">{SCREEN_LABEL[k] ?? k}</td>
              <td className="num">{c.score} / {c.max}</td>
              <td className="muted">{c.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {trace.impression && (
        <div style={{ marginTop: 10 }}>
          {trace.impression.probes.length > 0 && (
            <>
              <h3 className="glabel" style={{ margin: '0 0 4px' }}>最可能被追问的</h3>
              {trace.impression.probes.map((p, i) => (
                <p key={i} className="faint" style={{ margin: '2px 0' }}>
                  第 {p.bullet} 条：{p.question}
                </p>
              ))}
            </>
          )}
          {trace.impression.skimmed && (
            <p className="faint" style={{ marginTop: 6 }}>
              最容易被一眼跳过：{trace.impression.skimmed}
            </p>
          )}
          {trace.impression.note && (
            <p style={{ marginBottom: 0 }}>{trace.impression.note}</p>
          )}
        </div>
      )}
    </div>
  );
}

const SCREEN_LABEL: Record<string, string> = {
  must_coverage: 'JD 必需项',
  any_of_coverage: '任选其一',
  quantified: '可量化成果',
  nice_bonus: '加分项',
};
