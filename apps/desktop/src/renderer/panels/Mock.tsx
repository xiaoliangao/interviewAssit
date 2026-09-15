import { useCallback, useEffect, useRef, useState } from 'react';
import type { JobRow, MockPlan, MockQuestion, ReverseEdgeEffect } from '../../preload/index.js';

/**
 * 模拟面试（DESIGN §2.2 · 复盘 / plan S3.2）。
 *
 * ## 为什么在「练习」里，不在「面经」里
 *
 * 面经记的是**已经发生过的一场**；模拟是**你决定要做的一件事**。
 * 后者和刷题是同一类动作：你说了算，不是系统排期说了算。
 * 之前它藏在面经的「记一场面试」下拉里的第二项 —— 一个叫「面经」的地方
 * 没人会去找模拟面试，所以那等于没有这个功能。
 *
 * ## 出题为什么不给模型做
 *
 * 一场面试之所以像面试，是因为面试官手里拿着你的简历和这份 JD。
 * 所以每道题都标着「为什么问你这道」，而那句话指回库里的某一行：
 * 你采用的那版简历上的一条主张、JD 解析出的一个技术要求、你上次答错的那道题。
 * 模型能生成一套看起来很像的题，但它答不了「为什么是我」。
 *
 * ## 声音只走本机
 *
 * 题面里带着你简历上的内容（「你提到把超卖工单从每周 12 单降到 0」）。
 * 发给云端 TTS 等于把账本里那条主张发出去，所以这里只用系统自带的语音。
 * 没有本机语音就是文字模式 —— 问题一样问。
 */

const VERDICTS: { v: string; label: string; hint: string; cls: string }[] = [
  { v: 'solid', label: '答住了', hint: '被追问也答得住', cls: 'good' },
  { v: 'shaky', label: '不踏实', hint: '不是错，是「还不能拿出去讲」', cls: 'warn' },
  { v: 'failed', label: '没答上来', hint: '模拟里答砸只转待确认，不降责任等级', cls: 'bad' },
  { v: 'skipped', label: '跳过', hint: '', cls: '' },
];

const SRC: Record<string, { label: string; cls: string }> = {
  opener: { label: '开场', cls: '' },
  claim: { label: '简历深挖', cls: 'bad' },
  stack: { label: 'JD 要求', cls: 'warn' },
  gap: { label: '你没写的', cls: 'bad' },
  weak: { label: '你答错过', cls: 'warn' },
  library: { label: '题库', cls: '' },
  closer: { label: '反问', cls: '' },
};

export function Mock(props: { onError: (m: string) => void }): JSX.Element {
  const [phase, setPhase] = useState<'setup' | 'running' | 'done'>('setup');
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [jobId, setJobId] = useState<string>('');
  const [preview, setPreview] = useState<MockPlan | null>(null);
  const [plan, setPlan] = useState<MockPlan | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);

  const [idx, setIdx] = useState(0);
  const [turnId, setTurnId] = useState<string | null>(null);
  const [answer, setAnswer] = useState('');
  const [effects, setEffects] = useState<ReverseEdgeEffect[]>([]);
  const [busy, setBusy] = useState(false);

  const [voice, setVoice] = useState<{ available: boolean; voices: { id: string; label: string }[] }>(
    { available: false, voices: [] },
  );
  const [pickedVoice, setPickedVoice] = useState<string>('');
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    window.assit.jobs({ limit: 200 }).then(setJobs).catch(() => undefined);
    window.assit.ttsVoices().then(setVoice).catch(() => undefined);
  }, []);

  // 预览：还没开始之前就让你看到这一场会问什么、以及缺了什么。
  // 一场只有三道题的模拟必须解释得清，否则你会以为是功能坏了
  useEffect(() => {
    if (phase !== 'setup') return;
    window.assit.mockPlan({ jobId: jobId || null }).then(setPreview).catch((e: Error) => props.onError(e.message));
  }, [jobId, phase, props]);

  const current = plan?.questions[idx] ?? null;

  const say = useCallback((text: string) => {
    if (muted || !voice.available) return;
    void window.assit.ttsSpeak(text, pickedVoice || null).catch(() => undefined);
  }, [muted, voice.available, pickedVoice]);

  /** 进到第 n 题：写一条 turn，然后把题念出来 */
  const askedFor = useRef<number>(-1);
  useEffect(() => {
    if (phase !== 'running' || !plan || !sessionId) return;
    const q = plan.questions[idx];
    if (!q || askedFor.current === idx) return;
    askedFor.current = idx;
    window.assit
      .ivAddTurn({ sessionId, question: q.content, claimId: q.claimId })
      .then((id) => { setTurnId(id); say(q.content); })
      .catch((e: Error) => props.onError(e.message));
  }, [phase, plan, sessionId, idx, say, props]);

  // 离开这一屏就闭嘴。一个在后台自己念题的应用是个事故
  useEffect(() => () => { void window.assit.ttsStop().catch(() => undefined); }, []);

  const start = (): void => {
    setBusy(true);
    askedFor.current = -1;
    window.assit
      .mockStart({ jobId: jobId || null })
      .then((r) => {
        setSessionId(r.sessionId);
        setPlan(r.plan);
        setIdx(0);
        setAnswer('');
        setEffects([]);
        setPhase('running');
      })
      .catch((e: Error) => props.onError(e.message))
      .finally(() => setBusy(false));
  };

  const answerAnd = (verdict: string): void => {
    if (!turnId || !plan) return;
    setBusy(true);
    void window.assit.ttsStop().catch(() => undefined);
    window.assit
      .ivAnswer({ turnId, answer: answer.trim() || '（没作答）', verdict })
      .then((eff) => {
        setEffects((prev) => [...prev, ...eff]);
        setAnswer('');
        setTurnId(null);
        if (idx + 1 < plan.questions.length) setIdx(idx + 1);
        else setPhase('done');
      })
      .catch((e: Error) => props.onError(e.message))
      .finally(() => setBusy(false));
  };

  const quit = (): void => {
    void window.assit.ttsStop().catch(() => undefined);
    setPhase('done');
  };

  // ── 准备开场 ──
  if (phase === 'setup') {
    return (
      <>
        <div className="card">
          <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label className="field" style={{ minWidth: 280, flex: 1 }}>
              <span className="flabel">按哪个岗位面</span>
              <select value={jobId} onChange={(e) => setJobId(e.target.value)}>
                <option value="">不挑岗位（只从题库和错题里出）</option>
                {jobs.map((j) => (
                  <option key={j.jobId} value={j.jobId}>
                    {j.company} · {j.title}
                    {j.finalScore !== null ? ` · ${j.finalScore} 分` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field" style={{ minWidth: 170 }}>
              <span className="flabel">面试官的声音</span>
              {voice.available ? (
                <select value={pickedVoice} onChange={(e) => setPickedVoice(e.target.value)}>
                  <option value="">默认</option>
                  {voice.voices.map((v) => (
                    <option key={v.id} value={v.id}>{v.label}</option>
                  ))}
                </select>
              ) : (
                <span className="faint">这台机器没有中文语音，走文字模式</span>
              )}
            </label>
            <button className="primary" disabled={busy} onClick={start}>
              {busy ? '准备中…' : '开始'}
            </button>
          </div>
          <p className="faint" style={{ marginBottom: 0 }}>
            选了岗位，问的就是<b>这个岗位的 JD 要求</b>和<b>你投它用的那版简历</b>。
            不选岗位就是一场通用场，只从题库和你答错过的题里出。
          </p>
        </div>

        {preview && (
          <div className="card">
            <div className="row" style={{ alignItems: 'baseline' }}>
              <h2 style={{ margin: 0, flex: 1 }}>这一场会问什么</h2>
              <span className="muted">{preview.questions.length} 道 · {preview.seeking}档</span>
            </div>
            {preview.shortfall.length > 0 && (
              <ul className="points">
                {preview.shortfall.map((s: string, i: number) => (
                  <li key={i} className="faint">{s}</li>
                ))}
              </ul>
            )}
            <div className="tl">
              {preview.questions.map((q: MockQuestion, i: number) => (
                <div key={i} className="tl-row">
                  <div className="tl-when">
                    <span className={`tag ${SRC[q.source]?.cls ?? ''}`}>{SRC[q.source]?.label ?? q.source}</span>
                  </div>
                  <div className="tl-what">
                    {q.content}
                    <div className="faint">{q.why}</div>
                  </div>
                </div>
              ))}
            </div>
            <p className="faint" style={{ marginBottom: 0 }}>
              每道题后面那句是<b>它为什么问你</b>。一套说不出理由的题，和从八股册子里抽的没区别。
            </p>
          </div>
        )}
      </>
    );
  }

  // ── 面试进行中 ──
  if (phase === 'running' && current) {
    return (
      <>
        <div className="card">
          <div className="row" style={{ alignItems: 'baseline' }}>
            <span className={`tag ${SRC[current.source]?.cls ?? ''}`}>
              {SRC[current.source]?.label ?? current.source}
            </span>
            <span className="muted">第 {idx + 1} / {plan!.questions.length} 题</span>
            <div className="spacer" />
            {voice.available && (
              <>
                <button onClick={() => say(current.content)} disabled={muted}>重听</button>
                <button className={muted ? 'primary' : ''} onClick={() => {
                  setMuted(!muted);
                  if (!muted) void window.assit.ttsStop().catch(() => undefined);
                }}>
                  {muted ? '开声音' : '静音'}
                </button>
              </>
            )}
            <button onClick={quit}>结束这一场</button>
          </div>

          <p className="big" style={{ margin: '16px 0 6px', fontSize: 20, lineHeight: 1.6 }}>
            {current.content}
          </p>
          <p className="faint">{current.why}</p>

          <textarea
            rows={7}
            style={{ width: '100%' }}
            placeholder="照着你会在面试里说的话打。打字比想一遍慢，而慢恰恰是这件事的重点 —— 你在真实面试里也要把它说出口。"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />

          <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
            {VERDICTS.map((v) => (
              <button
                key={v.v}
                className={v.v === 'solid' ? 'primary' : ''}
                title={v.hint}
                disabled={busy || !turnId}
                onClick={() => answerAnd(v.v)}
              >
                {v.label}
              </button>
            ))}
            <span className="faint">自评完直接进下一题。</span>
          </div>
        </div>

        {current.claimId && (
          <p className="faint">
            这道题挂着简历上的一条主张。<b>模拟里答砸只会把它转成「待确认」</b> ——
            只有真实面试答不上来才会降责任等级，因为那才是关于这条主张最硬的证据。
          </p>
        )}
      </>
    );
  }

  // ── 结束 ──
  return (
    <div className="card">
      <h2>这一场结束了</h2>
      <p>
        答了 {idx} 道。整场记在<b>面经</b>里（类型是「模拟」），
        在那边可以逐题看、也可以<b>整场收进练习</b> —— 收进去的题是「未核实」，
        和你真面到的题分得清清楚楚。
      </p>
      {effects.length > 0 && (
        <>
          <h2 style={{ fontSize: 13 }}>账本上动了这几条</h2>
          <ul className="points">
            {effects.map((e, i) => (
              <li key={i}>
                <span className="mono faint">{e.claimId}</span> {e.field}：{e.from} → {e.to}
                <div className="faint">{e.reason}</div>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="row">
        <button className="primary" onClick={() => { setPhase('setup'); setPlan(null); setSessionId(null); }}>
          再来一场
        </button>
      </div>
    </div>
  );
}
