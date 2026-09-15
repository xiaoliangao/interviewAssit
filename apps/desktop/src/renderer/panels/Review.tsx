import { useCallback, useEffect, useState } from 'react';
import { Interview } from './Interview.js';
import type {
  ClaimDrillStat,
  ReverseEdgeEffect,
  SavedWriteup,
  SessionRow,
  TurnRow,
} from '../../preload/index.js';

/**
 * 面试复盘（DESIGN §8.2 / §8.6）。
 *
 * 这一屏是整个系统唯一的闭环所在：
 *   简历上一条主张 → 被追问 → 答不上来 → 账本里它降级 → 下一份简历不再那样写。
 *
 *
 * 流程刻意是「面完之后手打」，不是「实时记录」：面试当下不该有一个
 * 正在解析你对话的东西在跑（§8.5）。你记得的那几道题，就是最该复盘的那几道。
 */

const VERDICTS: { v: string; label: string; hint: string; cls: string }[] = [
  { v: 'solid', label: '答住了', hint: '被追问也答得住，这条主张的可信度反而上升', cls: 'good' },
  { v: 'shaky', label: '答得不踏实', hint: '不是错，是「还不能拿出去讲」→ 转待确认', cls: 'warn' },
  { v: 'failed', label: '没答上来', hint: '真实面试里这条会降责任等级', cls: 'bad' },
  { v: 'skipped', label: '跳过了', hint: '没问到 / 没答', cls: '' },
];

const KIND: Record<string, string> = { real: '真实面试', mock: '模拟', drill: '自测' };

export function Review(props: { onRecordingChange: (on: boolean) => void }): JSX.Element {
  /**
   * 「逐题复盘」和「录音」两栏。
   *
   * 它们以前是侧栏上两个平级的入口，而数据层早就把它们连在一起了
   * （`interview_sessions.recording_id`）—— 只有界面把它们劈开：
   * 你在一个 tab 录音，在另一个 tab 记题，屏幕上没有任何东西把两者连起来。
   *
   * 默认停在「逐题」：录音是面试当天那十分钟的事，而复盘是之后每次翻回来看的。
   */
  const [tab, setTab] = useState<'turns' | 'record'>('turns');
  /** 这一场里哪几轮已经吸收进练习了。界面据此把按钮变成「已收」 */
  const [absorbState, setAbsorbState] = useState<{ turnId: string; questionId: string | null }[]>([]);
  const [absorbed, setAbsorbed] = useState<number | null>(null);
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [turns, setTurns] = useState<TurnRow[]>([]);
  const [claims, setClaims] = useState<ClaimDrillStat[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [effects, setEffects] = useState<ReverseEdgeEffect[]>([]);
  const [writeup, setWriteup] = useState<SavedWriteup | null>(null);

  const [creating, setCreating] = useState(false);
  const [nl, setNl] = useState({ kind: 'real', label: '' });
  const [nq, setNq] = useState({ question: '', claimId: '' });
  const [draft, setDraft] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    window.assit.ivSessions().then(setSessions).catch((e: Error) => setError(e.message));
    window.assit.drillClaims().then(setClaims).catch(() => undefined);
  }, []);
  useEffect(load, [load]);

  const openSession = (id: string): void => {
    setOpenId(id);
    setWriteup(null);
    setEffects([]);
    window.assit.ivTurns(id).then(setTurns).catch((e: Error) => setError(e.message));
  };

  const reloadTurns = (): void => {
    if (openId) {
      window.assit.ivTurns(openId).then(setTurns).catch(() => undefined);
      // 哪几轮已经收进练习了。和题目一起取，否则打开一场面经时
      // 每一轮都显示成「未收」，点下去才发现早就收过
      window.assit.ivAbsorbed(openId).then(setAbsorbState).catch(() => undefined);
    }
    load();
  };

  const answer = async (t: TurnRow, verdict: string): Promise<void> => {
    setBusy(t.id);
    try {
      const fx = await window.assit.ivAnswer({
        turnId: t.id,
        answer: draft[t.id] ?? t.answer ?? '',
        verdict,
      });
      setEffects(fx);
      reloadTurns();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const current = sessions?.find((s) => s.id === openId) ?? null;

  if (tab === 'record') {
    return (
      <>
        <div className="page-head">
          <h1>面经</h1>
          <div className="spacer" />
          <button onClick={() => setTab('turns')}>逐题复盘</button>
          <button className="primary">录音</button>
        </div>
        <Interview onRecordingChange={props.onRecordingChange} />
      </>
    );
  }

  return (
    <>
      <div className="page-head">
        <h1>面经</h1>
        {sessions && <span className="muted">{sessions.length} 场</span>}
        <div className="spacer" />
        <button className="primary">逐题复盘</button>
        <button onClick={() => setTab('record')}>录音</button>
        <button onClick={() => setCreating(true)}>记一场面试</button>
      </div>
      <p className="sub">
        一场面试的完整记录：录音、逐题、我当时怎么答的。趁还记得打进来，自评一次 ——
        答不上来的主张会在账本里降级，<b>下一份简历不会再那样写</b>。
      </p>

      {error && <p className="err">{error}</p>}

      {effects.length > 0 && (
        <div className="card warn">
          <h2>账本变了</h2>
          {effects.map((f, i) => (
            <div key={i} className="comp">
              <span className="name mono">{f.field}</span>
              <span className="val">{f.from} → <b>{f.to}</b></span>
              <span className="faint">{f.reason}</span>
            </div>
          ))}
          <p className="faint" style={{ marginBottom: 0 }}>
            这是这套东西唯一真正的闭环。要撤销就去「事实库」改那条主张。
          </p>
        </div>
      )}

      {!openId ? (
        <div className="card">
          {sessions === null ? (
            <p className="spin">读取中…</p>
          ) : sessions.length === 0 ? (
            <div className="empty">
              还没有记过面试。面完一场，点右上角<b>「记一场面试」</b>，
              把记得的题打进来。这比事后凭印象写面经准得多。
            </div>
          ) : (
            <table>
              <thead>
                <tr><th>时间</th><th>面试</th><th className="num">问</th><th className="num">答砸</th><th>账本</th></tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id} onClick={() => openSession(s.id)}>
                    <td className="faint">{s.startedAt.slice(0, 10)}</td>
                    <td>
                      {s.kind === 'real' && <span className="tag bad">{KIND[s.kind]}</span>}
                      {s.kind !== 'real' && <span className="tag">{KIND[s.kind] ?? s.kind}</span>}
                      {s.label}
                    </td>
                    <td className="num">{s.answered}/{s.turns}</td>
                    <td className="num">{s.failed > 0 ? <b>{s.failed}</b> : <span className="faint">0</span>}</td>
                    <td>
                      {s.claimChanges > 0
                        ? <span className="tag warn">改了 {s.claimChanges} 处</span>
                        : <span className="faint">没变化</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <>
          <div className="card">
            <div className="row">
              <h2 style={{ flex: 1, margin: 0 }}>{current?.label}</h2>
              <button onClick={() => { setOpenId(null); setWriteup(null); }}>返回</button>
            </div>
            <p className="faint" style={{ marginTop: 6 }}>
              {KIND[current?.kind ?? ''] ?? ''}　{current?.startedAt.slice(0, 16).replace('T', ' ')}
            </p>

            <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
              <button
                disabled={busy !== ''}
                title="要调模型。挂了私有主张的那几轮只会走本机模型"
                onClick={() => {
                  setBusy('analyze');
                  void window.assit.ivAnalyze(openId, false)
                    .then((r) => {
                      setError(
                        r.skipped.length
                          ? `分析了 ${r.analyzed.length} 轮；跳过 ${r.skipped.map((s) => s.reason).join('、')}`
                          : null,
                      );
                      reloadTurns();
                    })
                    .catch((e: Error) => setError(e.message))
                    .finally(() => setBusy(''));
                }}
              >
                {busy === 'analyze' ? '分析中…' : '逐答分析'}
              </button>
              <button disabled={busy !== ''}
                onClick={() => {
                  setBusy('wu');
                  void window.assit.ivWriteup(openId, false)
                    .then(setWriteup).catch((e: Error) => setError(e.message)).finally(() => setBusy(''));
                }}>
                生成面经
              </button>
              <button disabled={busy !== ''}
                title="只带你逐轮标过「可公开」的那些。人是真的会把面经发出去"
                onClick={() => {
                  setBusy('wu');
                  void window.assit.ivWriteup(openId, true)
                    .then(setWriteup).catch((e: Error) => setError(e.message)).finally(() => setBusy(''));
                }}>
                生成可公开版
              </button>
            </div>

            {writeup && (
              <div className={`card ${writeup.maxVisibility !== 'public' ? 'warn' : ''}`} style={{ marginTop: 12 }}>
                <div className="row">
                  <b style={{ flex: 1 }}>
                    写好了：{writeup.included} 轮
                    {writeup.excluded > 0 && <span className="faint">，挡下 {writeup.excluded} 轮</span>}
                  </b>
                  <button onClick={() => void window.assit.reveal(writeup.file)}>在访达中显示</button>
                </div>
                {writeup.maxVisibility !== 'public' && (
                  <p className="faint" style={{ margin: '6px 0 0' }}>
                    ⚠️ 里面有 <b>{writeup.maxVisibility}</b> 级内容，<b>不要直接发到牛客/脉脉</b>。
                    要发就先逐轮标「可公开」，再生成可公开版。
                  </p>
                )}
                <div className="jd" style={{ marginTop: 10 }}>{writeup.markdown}</div>
              </div>
            )}
          </div>

          <div className="card">
            <div className="row">
              <h2 style={{ flex: 1, margin: 0 }}>这场问了什么</h2>
              {turns.length > 0 && (
                <button
                  disabled={busy === 'absorb'}
                  title="把这一场的题收进练习的复习队列"
                  onClick={() => {
                    setBusy('absorb'); setError(null);
                    void window.assit
                      .ivAbsorbSession(openId!)
                      .then((r) => {
                        setAbsorbed(r.absorbed.length);
                        return window.assit.ivAbsorbed(openId!).then(setAbsorbState);
                      })
                      .catch((e: Error) => setError(e.message))
                      .finally(() => setBusy(''));
                  }}
                >
                  {busy === 'absorb' ? '收录中…' : '整场收进练习'}
                </button>
              )}
            </div>
            {/* 面完一场记下来的题，以前就停在这一场里 —— 进不了复习队列，
                下次还是忘。而那恰恰是最该复习的一批：有人真的拿它筛过你 */}
            <p className="faint" style={{ marginTop: 4 }}>
              真实面试的题收进去就是<b>已核实</b>，复习时排在最前、重复得也更密。
              {absorbed !== null && <> 这次收了 {absorbed} 道。</>}
            </p>
            <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <input style={{ flex: 1, minWidth: 240 }} placeholder="面试官问了什么？"
                value={nq.question} onChange={(e) => setNq({ ...nq, question: e.target.value })} />
              <select value={nq.claimId} onChange={(e) => setNq({ ...nq, claimId: e.target.value })}>
                <option value="">不挂主张（八股题）</option>
                {claims.map((c) => (
                  <option key={c.claimId} value={c.claimId}>{c.fact.slice(0, 40)}</option>
                ))}
              </select>
              <button disabled={!nq.question.trim()}
                onClick={() => {
                  void window.assit
                    .ivAddTurn({ sessionId: openId, question: nq.question, claimId: nq.claimId || null })
                    .then(() => { setNq({ question: '', claimId: nq.claimId }); reloadTurns(); })
                    .catch((e: Error) => setError(e.message));
                }}>
                加进来
              </button>
            </div>
            <p className="faint">
              挂上主张，这道题的成败才会回到账本。<b>所有回答默认都算私密</b>，
              要进公开面经得逐轮标「可公开」。
            </p>

            {turns.length === 0 ? (
              <div className="empty">还没记题。想起一道打一道。</div>
            ) : (
              turns.map((t) => (
                <div key={t.id} className="card" style={{ background: 'var(--bg)' }}>
                  <div className="row" style={{ alignItems: 'baseline' }}>
                    <b style={{ flex: 1 }}>{t.seq}. {t.question}</b>
                    {/* 公开导出的唯一入口。点这一下就是你在说「这段话里没有
                        雇主内部信息」—— 没有任何自动规则能替你做这个判断 */}
                    {t.publicReviewedAt ? (
                      <button className="tag good" title={`已审阅：${t.publicReviewedAt.slice(0, 16).replace('T', ' ')}`}
                        onClick={() => { void window.assit.ivUnmarkPublic(t.id).then(reloadTurns); }}>
                        可公开 ✓
                      </button>
                    ) : (
                      <button className="tag" title="标成可以进公开面经。挂着私有主张的轮次点不动"
                        onClick={() => {
                          void window.assit.ivMarkPublic(t.id).then(reloadTurns)
                            .catch((e: Error) => setError(e.message));
                        }}>
                        标为可公开
                      </button>
                    )}
                    {/* 逐轮收进练习。整场收也行，但一场里往往只有两三道
                        值得再练 —— 其余的你当场就答明白了 */}
                    {absorbState.find((a) => a.turnId === t.id)?.questionId ? (
                      <span className="tag good" title="已经在练习的复习队列里">已收进练习</span>
                    ) : (
                      <button className="tag" title="收进练习的复习队列"
                        onClick={() => {
                          void window.assit.ivAbsorbTurn(t.id)
                            .then(() => window.assit.ivAbsorbed(openId!).then(setAbsorbState))
                            .catch((e: Error) => setError(e.message));
                        }}>
                        收进练习
                      </button>
                    )}
                    {t.visibility !== 'public' && <span className="tag warn">{t.visibility}</span>}
                    {t.verdict && (
                      <span className={`tag ${VERDICTS.find((v) => v.v === t.verdict)?.cls ?? ''}`}>
                        {VERDICTS.find((v) => v.v === t.verdict)?.label ?? t.verdict}
                      </span>
                    )}
                  </div>
                  {t.claimFact && <p className="faint" style={{ margin: '4px 0' }}>关联主张：{t.claimFact}</p>}
                  <textarea
                    rows={2}
                    style={{ width: '100%', marginTop: 6 }}
                    placeholder="我当时怎么答的？（写下来，逐答分析才有东西可对）"
                    value={draft[t.id] ?? t.answer ?? ''}
                    onChange={(e) => setDraft({ ...draft, [t.id]: e.target.value })}
                  />
                  <div className="row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
                    {VERDICTS.map((v) => (
                      <button key={v.v} title={v.hint} disabled={busy === t.id}
                        className={t.verdict === v.v ? 'primary' : ''}
                        onClick={() => void answer(t, v.v)}>
                        {v.label}
                      </button>
                    ))}
                  </div>
                  {t.modelFeedback && (
                    <div style={{ marginTop: 8 }}>
                      <div className="faint">模型建议（不是你说过的话）</div>
                      <div className="jd" style={{ maxHeight: 200 }}>{fmtFeedback(t.modelFeedback)}</div>
                    </div>
                  )}
                </div>
              ))
            )}
            <p className="faint" style={{ marginBottom: 0 }}>
              <b>判定由你填，不是模型判的。</b>让模型判会同时产生两种错误：把你答得好的判砸
              （于是降级了一条真主张），和把你糊弄过去的判过（于是那条主张继续留在简历上）。后者更贵。
            </p>
          </div>
        </>
      )}

      {creating && (
        <div className="drawer-backdrop" onClick={() => setCreating(false)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="row"><h2 style={{ flex: 1 }}>记一场面试</h2><button onClick={() => setCreating(false)}>关闭</button></div>
            <div className="form-grid">
              <label>类型</label>
              <select value={nl.kind} onChange={(e) => setNl({ ...nl, kind: e.target.value })}>
                <option value="real">真实面试</option>
                <option value="mock">模拟面试</option>
                <option value="drill">自测</option>
              </select>
              <label>名称 *</label>
              <input placeholder="某某科技 · 后端一面"
                value={nl.label} onChange={(e) => setNl({ ...nl, label: e.target.value })} />
            </div>
            <p className="faint">
              <b>类型不是标签，它改变后果。</b>真实面试里答不上来会直接降责任等级：
              那是关于一条主张最强的证据。模拟里答砸只转「待确认」：那可能只是没准备，
              不该因此改写一段可能是真的经历。
            </p>
            <button className="primary" disabled={!nl.label.trim()}
              onClick={() => {
                void window.assit.ivStart({ kind: nl.kind, label: nl.label })
                  .then((id) => { setCreating(false); setNl({ kind: nl.kind, label: '' }); load(); openSession(id); })
                  .catch((e: Error) => setError(e.message));
              }}>
              开始记
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** model_feedback 是 JSON；旧数据可能是一段纯文本，不该因此渲染失败。 */
function fmtFeedback(raw: string): string {
  try {
    const a = JSON.parse(raw) as { missed?: string[]; better?: string; followups?: string[] };
    return [
      a.missed?.length ? `漏掉的点：\n${a.missed.map((m) => `· ${m}`).join('\n')}` : '',
      a.better ? `下次怎么讲：${a.better}` : '',
      a.followups?.length ? `接下来会追：\n${a.followups.map((f) => `· ${f}`).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  } catch {
    return raw;
  }
}
