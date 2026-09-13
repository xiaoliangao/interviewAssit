import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AttemptResult, PracticeBoard, PracticeItem, QuestionKind, TopicCoverage, TrackView,
} from '../../preload/index.js';
import { Tracks } from './Tracks.js';

/**
 * 专项练习：八股与算法（DESIGN §9.4）。
 *
 * 和「题库 & 复习」的分工：
 *   复习 = 系统说了算。今天到期哪些，就看哪些。
 *   练习 = 你说了算。「今天就练 DP」，不管到不到期。
 *
 * 结果回流到同一张复习表 —— 两套互不知情的记录会让「我到底会不会这道题」
 * 有两个答案，那比没有记录更糟。
 *
 * 这一页在库是空的时候也有用：它显示的是**大纲对照下你缺哪一块**。
 * 「今天到期 0 题」没有信息量，「MySQL 这 9 个考点你一道题都没有」有。
 */

type Kind = QuestionKind;

const GRADES: Record<Kind, { g: number; label: string; hint: string }[]> = {
  concept: [
    { g: 5, label: '讲得清楚', hint: '能讲出取舍，不只是背下来' },
    { g: 4, label: '答上来了', hint: '' },
    { g: 3, label: '磕磕绊绊', hint: '' },
    { g: 2, label: '没答上来', hint: '重复次数归零，明天还来' },
    { g: 0, label: '完全不会', hint: '重复次数归零，且难度画像下调' },
  ],
  algorithm: [
    { g: 5, label: '一次写对', hint: '思路和边界都没卡' },
    { g: 4, label: '写出来了，改了几次', hint: '' },
    { g: 3, label: '想到了但写得很挣扎', hint: '' },
    { g: 2, label: '看了提示才写出来', hint: '重复次数归零' },
    { g: 0, label: '直接看题解', hint: '重复次数归零，且难度画像下调' },
  ],
  // 代码练习的口径不是「写没写出来」，是**写完之后追问答不答得上** ——
  // 面试问的从来不是你写没写过，是你为什么这么写。
  coding: [
    { g: 5, label: '写出来了，追问也答得上', hint: '这才算这一段过了' },
    { g: 4, label: '写出来了，追问磕磕绊绊', hint: '' },
    { g: 3, label: '写出来了，但查了不少资料', hint: '' },
    { g: 2, label: '照着资料才写出来', hint: '重复次数归零' },
    { g: 0, label: '没写出来', hint: '重复次数归零' },
  ],
};

const DIFF: Record<string, { label: string; cls: string }> = {
  easy: { label: '简单', cls: 'good' },
  medium: { label: '中等', cls: 'warn' },
  hard: { label: '困难', cls: 'bad' },
};

function mmss(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

export function Practice(): JSX.Element {
  const [kind, setKind] = useState<Kind>('concept');
  const [view, setView] = useState<'outline' | 'tracks'>('outline');
  const [tracks, setTracks] = useState<TrackView[] | null>(null);
  const [board, setBoard] = useState<PracticeBoard | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [queue, setQueue] = useState<PracticeItem[] | null>(null);
  const [queueLabel, setQueueLabel] = useState('');
  const [idx, setIdx] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [note, setNote] = useState('');
  const [last, setLast] = useState<AttemptResult | null>(null);

  const [seconds, setSeconds] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const [adding, setAdding] = useState<{ topic: string } | null>(null);
  const [nq, setNq] = useState({ content: '', sourceType: 'manual', sourceRef: '', difficulty: '', url: '' });

  const load = useCallback(() => {
    window.assit.practiceBoard(kind).then(setBoard).catch((e: Error) => setError(e.message));
  }, [kind]);
  useEffect(load, [load]);

  const loadTracks = useCallback(() => {
    window.assit.tracksBoard().then(setTracks).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => { if (view === 'tracks') loadTracks(); }, [view, loadTracks]);

  // 计时只对算法题开。八股题想久一点不等于答得差，
  // 给它挂个秒表只会制造一种「快=好」的错觉。
  const startTimer = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    setSeconds(0);
    if (kind !== 'algorithm') return;
    timer.current = setInterval(() => setSeconds((s) => s + 1), 1000);
  }, [kind]);

  const stopTimer = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => stopTimer, [stopTimer]);

  const start = (topic: string | null, label: string, weakOnly = false, as?: Kind): void => {
    setError(null);
    if (as && as !== kind) setKind(as);
    window.assit
      .practiceQueue({ kind: as ?? kind, topic, weakOnly, limit: 40 })
      .then((q) => {
        setQueue(q);
        setQueueLabel(label);
        setIdx(0);
        setRevealed(false);
        setNote('');
        setLast(null);
        startTimer();
      })
      .catch((e: Error) => setError(e.message));
  };

  const quit = (): void => {
    stopTimer();
    setQueue(null);
    load();
  };

  const current = queue?.[idx] ?? null;

  const grade = async (g: number): Promise<void> => {
    if (!current) return;
    stopTimer();
    try {
      const r = await window.assit.practiceAttempt({
        questionId: current.id,
        grade: g,
        seconds: kind === 'algorithm' ? seconds : null,
        note,
      });
      setLast(r);
      setNote('');
      setRevealed(false);
      if (idx + 1 < (queue?.length ?? 0)) {
        setIdx(idx + 1);
        startTimer();
      } else {
        setQueue([]);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const addTo = (topic: string): void => {
    setAdding({ topic });
    setNq({ content: '', sourceType: 'manual', sourceRef: '', difficulty: '', url: '' });
  };

  // ── 练习进行中 ──
  if (queue) {
    return (
      <>
        <div className="page-head">
          <h1>{queueLabel}</h1>
          {queue.length > 0 && <span className="muted">{idx + 1} / {queue.length}</span>}
          {kind === 'algorithm' && current && <span className="mono muted">{mmss(seconds)}</span>}
          <div className="spacer" />
          <button onClick={quit}>结束</button>
        </div>

        {error && <p className="err">{error}</p>}
        {last && (
          <p className="sub">
            {last.counted ? '✓ ' : '· '}{last.reason}
            {last.dueInDays !== undefined && <> 下次 {last.dueInDays} 天后。</>}
          </p>
        )}

        {!current ? (
          <div className="card">
            <div className="empty">这一组过完了。</div>
            <div className="row" style={{ justifyContent: 'center' }}>
              <button className="primary" onClick={quit}>回到大纲</button>
            </div>
          </div>
        ) : (
          <div className="card">
            <div className="row" style={{ alignItems: 'baseline' }}>
              {current.topic && <span className="tag">{current.topic}</span>}
              {current.difficulty && (
                <span className={`tag ${DIFF[current.difficulty]?.cls ?? ''}`}>
                  {DIFF[current.difficulty]?.label ?? current.difficulty}
                </span>
              )}
              {current.origin === 'real_interview' && <span className="tag bad">真实面试考过</span>}
              {!current.due && <span className="tag warn">还没到复习日</span>}
              <div className="spacer" />
              <span className="faint">练过 {current.attempts} 次</span>
            </div>

            <p className="big" style={{ margin: '14px 0', fontSize: 20, lineHeight: 1.5 }}>{current.content}</p>
            <p className="faint">
              来源：{current.sourceRef}
              {current.url && (
                <>
                  　<a href="#" onClick={(e) => { e.preventDefault(); void window.assit.openExternal(current.url!); }}>
                    打开原题
                  </a>
                </>
              )}
            </p>

            {!current.due && (
              <p className="faint">
                这题今天不到期。<b>提前练答对了不会改下次时间</b> —— 刚看过就答得出，不算记住了；
                但答不上来算数，复习日会被立刻拉回来。
              </p>
            )}

            {!revealed ? (
              <button className="primary" onClick={() => setRevealed(true)}>
                {kind === 'algorithm' ? '我写完了，看答案' : '看答案'}
              </button>
            ) : (
              <>
                <div className="card" style={{ background: 'var(--bg)' }}>
                  <h2>标准答案</h2>
                  <div className="jd">{current.answerStandard ?? '（还没写）'}</div>
                  <h2 style={{ marginTop: 14 }}>我的答法</h2>
                  <div className="jd">
                    {current.answerMine ?? '（还没写。接上自己的 claim，面试时讲的才是你做过的事）'}
                  </div>
                </div>

                <textarea
                  rows={2}
                  style={{ width: '100%', marginTop: 10 }}
                  placeholder="这次卡在哪？（可留空。写一句，下次重做时你会感谢自己）"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />

                <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
                  {GRADES[kind].map((g) => (
                    <button key={g.g} className={g.g >= 4 ? 'primary' : ''} title={g.hint}
                      onClick={() => void grade(g.g)}>
                      {g.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </>
    );
  }

  // ── 大纲与覆盖 ──
  const tabs = (
    <div className="row" style={{ marginBottom: 14 }}>
      <button className={view === 'outline' && kind === 'concept' ? 'primary' : ''}
        onClick={() => { setView('outline'); setKind('concept'); }}>八股</button>
      <button className={view === 'outline' && kind === 'algorithm' ? 'primary' : ''}
        onClick={() => { setView('outline'); setKind('algorithm'); }}>算法</button>
      <button className={view === 'tracks' ? 'primary' : ''} onClick={() => setView('tracks')}>学习路线</button>
      <div className="spacer" />
      {view === 'outline' && board && board.total > 0 && (
        <>
          <button onClick={() => start(null, kind === 'concept' ? '八股 · 全部' : '算法 · 全部')}>练全部</button>
          <button onClick={() => start(null, '只练错过的', true)}>只练错过的</button>
        </>
      )}
    </div>
  );

  const card = (t: TopicCoverage, off = false): JSX.Element => (
    <div key={t.topic} className={`topic ${t.total === 0 ? 'empty-topic' : ''}`}>
      <div className="row" style={{ alignItems: 'baseline' }}>
        <b style={{ flex: 1 }}>{t.topic}</b>
        {t.due > 0 && <span className="tag bad">{t.due} 到期</span>}
        {t.real > 0 && <span className="tag warn">{t.real} 真题</span>}
      </div>
      <div className="faint" style={{ margin: '4px 0 8px' }}>
        {t.total === 0 ? (
          off ? '0 题' : <>这块<b>一道题都没有</b>{t.points.length > 0 && <> · 提纲里有 {t.points.length} 个考点</>}</>
        ) : (
          <>{t.total} 题 · 稳 {t.solid} · 弱 {t.weak}</>
        )}
      </div>
      {t.points.length > 0 && (
        <details>
          <summary className="faint">考点</summary>
          <ul className="points">{t.points.map((p) => <li key={p}>{p}</li>)}</ul>
        </details>
      )}
      <div className="row" style={{ marginTop: 8 }}>
        {t.total > 0 && (
          <button onClick={() => start(t.topic, `${t.topic} · 专项`)}>练这块</button>
        )}
        <button onClick={() => addTo(t.topic)}>加题</button>
      </div>
    </div>
  );

  return (
    <>
      <div className="page-head">
        <h1>练习</h1>
        {board && <span className="muted">{board.total} 题 · 今天到期 {board.due}</span>}
      </div>
      <p className="sub">
        按大纲挑一块练，不管到不到期。这和「题库 &amp; 复习」是两件事 ——
        那边是系统告诉你今天该看什么，这边是你自己说今天想练什么。
      </p>

      {tabs}
      {error && <p className="err">{error}</p>}

      {view === 'tracks' ? (
        <Tracks
          tracks={tracks}
          onChanged={() => { loadTracks(); load(); }}
          onPractice={(topic, label) => start(topic, label, false, 'coding')}
          onError={setError}
        />
      ) : !board ? (
        <p className="spin">读取中…</p>
      ) : (
        <>
          {board.total === 0 && (
            <div className="card warn">
              <b>{kind === 'concept' ? '八股' : '算法'}题库还是空的。</b>
              <div className="faint" style={{ marginTop: 4 }}>
                下面是提纲，不是题目 —— <b>题目必须有来源</b>，我不会凭空造一批塞进你的库里，
                那样你会以为自己在练真题。挑一块点「加题」，把你面到的、看到的题录进来。
                真实面试碰到的那些优先：它们复习得更密。
              </div>
            </div>
          )}

          <div className="topic-grid">{board.topics.map((t) => card(t))}</div>

          {board.offSyllabus.length > 0 && (
            <>
              <h2 style={{ fontSize: 13, margin: '20px 0 8px' }}>提纲之外</h2>
              <p className="faint" style={{ marginTop: 0 }}>
                你自己录的分类。不并进「其它」—— 这里常常是你简历上的主线。
              </p>
              <div className="topic-grid">{board.offSyllabus.map((t) => card(t, true))}</div>
            </>
          )}
        </>
      )}

      {adding && (
        <div className="drawer-backdrop" onClick={() => setAdding(null)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="row">
              <h2 style={{ flex: 1 }}>加一道题 · {adding.topic}</h2>
              <button onClick={() => setAdding(null)}>关闭</button>
            </div>
            <p className="faint">
              <b>来源必填。</b>一道大厂真题和一道不知哪抄来的题，复习优先级不一样；
              没有来源的题进了库就再也分不清。
            </p>
            <textarea rows={5} style={{ width: '100%' }} placeholder="题目"
              value={nq.content} onChange={(e) => setNq({ ...nq, content: e.target.value })} />
            <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <select value={nq.sourceType} onChange={(e) => setNq({ ...nq, sourceType: e.target.value })}>
                <option value="real_interview">我面到的真题</option>
                <option value="manual">手动录入的面经</option>
                <option value="web_scrape">网上看到的</option>
                <option value="official_doc">官方文档</option>
              </select>
              <input style={{ minWidth: 220, flex: 1 }} placeholder="来源 *（如「2026-09-12 某某科技一面」或链接）"
                value={nq.sourceRef} onChange={(e) => setNq({ ...nq, sourceRef: e.target.value })} />
            </div>
            {kind === 'algorithm' && (
              <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                <select value={nq.difficulty} onChange={(e) => setNq({ ...nq, difficulty: e.target.value })}>
                  <option value="">难度（可留空）</option>
                  <option value="easy">简单</option>
                  <option value="medium">中等</option>
                  <option value="hard">困难</option>
                </select>
                <input style={{ minWidth: 240, flex: 1 }} placeholder="原题链接（可留空）"
                  value={nq.url} onChange={(e) => setNq({ ...nq, url: e.target.value })} />
              </div>
            )}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="primary" disabled={!nq.content.trim() || !nq.sourceRef.trim()}
                onClick={() => {
                  void window.assit
                    .drillAdd({
                      content: nq.content,
                      topic: adding.topic,
                      kind,
                      sourceType: nq.sourceType,
                      sourceRef: nq.sourceRef,
                      difficulty: (nq.difficulty || null) as 'easy' | 'medium' | 'hard' | null,
                      url: nq.url || null,
                    })
                    .then(() => {
                      setNq({ ...nq, content: '', url: '' });
                      load();
                    })
                    .catch((e: Error) => setError(e.message));
                }}>
                加入题库
              </button>
              <span className="faint">加完可以接着录下一道，来源会留着。</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
