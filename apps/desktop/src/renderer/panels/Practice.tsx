import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AttemptResult, ExpandResult, MdParseResult, PracticeBoard, PracticeItem, QuestionKind,
  TopicCoverage, TrackView,
} from '../../preload/index.js';
import { Drill } from './Drill.js';
import { Mock } from './Mock.js';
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
 * 这一页在库是空的时候也有用：它显示的是大纲对照下你缺哪一块。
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
  // 代码练习的口径不是「写没写出来」，是写完之后追问答不答得上 ——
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
  const [view, setView] = useState<'outline' | 'tracks' | 'due' | 'mock'>('outline');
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
  /** 正在扩展哪一块。扩展产出的是提案，要勾了才入库 */
  const [expanding, setExpanding] = useState<string | null>(null);
  /** 从 Markdown 笔记导题。和扩展一样：先看清楚导进来的是什么，再点确认 */
  const [importing, setImporting] = useState(false);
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
                今天不到期：<b>答对了不改下次时间，答不上来算数</b>。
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
      {/* 「今天该复习」和上面三栏的区别只有一个：谁决定练什么。
          这一栏由 SM-2 排期，其余三栏由你自己挑。以前它是侧栏上一个独立的
          「题库」入口，于是同一批题在两个地方露面，而你得先想清楚今天该去哪个 */}
      <button className={view === 'due' ? 'primary' : ''} onClick={() => setView('due')}>今天该复习</button>
      {/* 模拟是「你决定要做的一件事」，和刷题同一类动作 —— 所以在练习里，
          不在面经里。面经记的是已经发生过的一场，没人会去那里找模拟 */}
      <button className={view === 'mock' ? 'primary' : ''} onClick={() => setView('mock')}>模拟面试</button>
      <div className="spacer" />
      {view === 'outline' && board && board.total > 0 && (
        <>
          <button onClick={() => start(null, kind === 'concept' ? '全部八股题' : '全部算法题')}>练全部</button>
          <button onClick={() => start(null, '只练错过的', true)}>只练错过的</button>
        </>
      )}
      {view === 'outline' && (
        <button title="从你自己整理的 Markdown 笔记里认题" onClick={() => setImporting(true)}>
          导入 Markdown
        </button>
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
          off ? '0 题' : <>这块<b>一道题都没有</b>{t.points.length > 0 && <>，提纲里有 {t.points.length} 个考点</>}</>
        ) : (
          <>{t.total} 题，稳 {t.solid}，弱 {t.weak}</>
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
          <button onClick={() => start(t.topic, `${t.topic} 专项`)}>练这块</button>
        )}
        <button onClick={() => addTo(t.topic)}>加题</button>
        {t.total > 0 && (
          <button title="从这块已有的题往下长几道" onClick={() => setExpanding(t.topic)}>扩展…</button>
        )}
      </div>
    </div>
  );

  return (
    <>
      <div className="page-head">
        <h1>练习</h1>
        {board && <span className="muted">{board.total} 题，今天到期 {board.due}</span>}
      </div>
      <p className="sub">
        {view === 'mock'
          ? '按某个岗位的 JD 和你投它用的那版简历出题。每道题都说得出为什么问你。'
          : '你自己挑一块练，不管到不到期。「今天该复习」那一栏是系统说了算。'}
      </p>

      {tabs}
      {error && <p className="err">{error}</p>}

      {view === 'due' ? (
        <Drill />
      ) : view === 'mock' ? (
        <Mock onError={setError} />
      ) : view === 'tracks' ? (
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
                下面是提纲，不是题目。挑一块点「加题」，把你面到的、看到的录进来，
                <b>真实面试碰到的优先</b>：它们复习得更密。
              </div>
            </div>
          )}

          <div className="topic-grid">{board.topics.map((t) => card(t))}</div>

          {board.offSyllabus.length > 0 && (
            <>
              <h2 style={{ fontSize: 13, margin: '20px 0 8px' }}>提纲之外</h2>
              <p className="faint" style={{ marginTop: 0 }}>
                你自己录的分类，不并进「其它」。这里常常是你简历上的主线。
              </p>
              <div className="topic-grid">{board.offSyllabus.map((t) => card(t, true))}</div>
            </>
          )}
        </>
      )}

      {expanding && (
        <ExpandDrawer
          topic={expanding}
          onClose={() => setExpanding(null)}
          onAdded={() => { void load(); }}
        />
      )}

      {importing && (
        <ImportMdDrawer
          kind={kind}
          onClose={() => setImporting(false)}
          onAdded={() => { void load(); }}
        />
      )}

      {adding && (
        <div className="drawer-backdrop" onClick={() => setAdding(null)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="row">
              <h2 style={{ flex: 1 }}>加一道题：{adding.topic}</h2>
              <button onClick={() => setAdding(null)}>关闭</button>
            </div>
            <p className="faint">
              <b>来源必填</b>。大厂真题和不知哪抄来的题，复习优先级不一样。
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

const SEEKINGS = ['实习', '校招', '社招'] as const;
const DIFFS: { v: 'easy' | 'medium' | 'hard'; label: string; hint: string }[] = [
  { v: 'easy', label: '基础', hint: '能说清概念和常见用法' },
  { v: 'medium', label: '进阶', hint: '要讲得出取舍和边界' },
  { v: 'hard', label: '深入', hint: '要扛得住连续追问，涉及权衡与失败场景' },
];

/**
 * 从已有的题往下扩展（drill/expand.ts）。
 *
 * 两件事在界面上必须说清楚，否则这个功能会悄悄污染题库：
 *
 *   - 产出是提案，不是题目。默认一条都不勾，你看过才收。
 *   - 收进来的题可信度是「未核实」。它没被任何一场真实面试验证过，
 *     和你面到的真题不是一回事，复习权重也不一样。
 */
function ExpandDrawer(props: {
  topic: string;
  onClose: () => void;
  onAdded: () => void;
}): JSX.Element {
  const [seeking, setSeeking] = useState<(typeof SEEKINGS)[number]>('社招');
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<ExpandResult | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const [added, setAdded] = useState<number>(0);

  const run = (): void => {
    setBusy(true); setErr(null); setRes(null); setPicked(new Set()); setAdded(0);
    window.assit
      .drillExpand({ seeking, difficulty, topic: props.topic })
      .then((r) => setRes(r))
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };

  const accept = async (): Promise<void> => {
    if (!res) return;
    setBusy(true); setErr(null);
    try {
      let n = 0;
      for (const i of picked) {
        const p = res.proposals[i];
        if (!p) continue;
        await window.assit.drillAcceptExpanded({
          content: p.content, fromId: p.fromId, seeking, difficulty,
        });
        n += 1;
      }
      setAdded(n);
      setPicked(new Set());
      props.onAdded();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="drawer-backdrop" onClick={props.onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 style={{ flex: 1 }}>扩展题库：{props.topic}</h2>
          <button onClick={props.onClose}>关闭</button>
        </div>
        <p className="faint">
          从这一块<b>已有的题</b>往下长。不会凭空生成一套题库 ——
          那种题你没法判断它会不会真的被问到。
        </p>

        <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
          {SEEKINGS.map((s) => (
            <button key={s} className={seeking === s ? 'pick on' : 'pick'} onClick={() => setSeeking(s)}>
              {s}
            </button>
          ))}
          <span className="spacer" />
          {DIFFS.map((d) => (
            <button
              key={d.v}
              className={difficulty === d.v ? 'pick on' : 'pick'}
              title={d.hint}
              onClick={() => setDifficulty(d.v)}
            >
              {d.label}
            </button>
          ))}
        </div>
        <p className="faint" style={{ margin: '4px 0 8px' }}>
          {DIFFS.find((d) => d.v === difficulty)!.hint}
        </p>

        <button className="primary" disabled={busy} onClick={run}>
          {busy ? '生成中…' : res ? '重新生成' : '生成'}
        </button>

        {err && <p className="err">{err}</p>}
        {added > 0 && <p className="ok">已收进题库 {added} 道。</p>}

        {res && (
          <div style={{ marginTop: 12 }}>
            <div className="faint">
              基于 {res.basedOn.length} 道已有的题 · 走 <b>{res.provider}</b> · 敏感级 {res.visibility}
            </div>
            {res.dropped.length > 0 && (
              <p className="faint">
                校验丢掉了 {res.dropped.length} 条：{res.dropped.map((d) => d.reason).join('、')}。
                指不回任何一道已有题目的产出不会给你看。
              </p>
            )}
            {res.proposals.length === 0 ? (
              <div className="empty">这次没有可用的产出。换个难度再试一次。</div>
            ) : (
              <>
                <p className="faint" style={{ marginBottom: 4 }}>
                  勾上你认为<b>这一档确实会问</b>的。收进来的题标为「未核实」，
                  复习优先级低于你真面到的题。
                </p>
                {res.proposals.map((p, i) => (
                  <div key={i} className={`comp${p.duplicate ? ' faint' : ''}`} style={{ alignItems: 'flex-start' }}>
                    <input
                      type="checkbox"
                      checked={picked.has(i)}
                      onChange={(e) => {
                        setPicked((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(i); else next.delete(i);
                          return next;
                        });
                      }}
                    />
                    <div style={{ flex: 1 }}>
                      <div>{p.content}{p.duplicate && <span className="tag warn"> 库里已有</span>}</div>
                      <div className="faint">{p.rationale}</div>
                      <div className="faint">扩展自：{p.fromContent}</div>
                    </div>
                  </div>
                ))}
                <div className="row" style={{ marginTop: 8 }}>
                  <button className="primary" disabled={busy || picked.size === 0} onClick={() => void accept()}>
                    收进题库（{picked.size}）
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 从自己整理的 Markdown 笔记导题（drill/import-md.ts）。
 *
 * 解析是确定性的，不让模型碰：你导进来的是自己整理的笔记，标题分了块、
 * 条目就是题，结构本身已经把答案写明白了。让模型再读一遍只会多两种失败 ——
 * 漏掉条目，以及顺手「改进」你的措辞。
 *
 * 界面上有两件事必须说清楚：
 *   - 跳过了什么要逐类报出来。否则「我文件里明明有 80 条，怎么只认出 30 条」
 *     没法查，而那是这类导入最常见的抱怨。
 *   - 可信度默认「未核实」。只有你明确勾了「这是我面到的真题」才升级 ——
 *     那句话是你说的，不是从文件格式里推出来的。
 */
function ImportMdDrawer(props: {
  kind: Kind;
  onClose: () => void;
  onAdded: () => void;
}): JSX.Element {
  const [parsed, setParsed] = useState<MdParseResult | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [real, setReal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ added: number; skippedDuplicates: number } | null>(null);

  const pick = (): void => {
    setBusy(true); setErr(null); setDone(null);
    // 选文件、读、解析都在主进程里走完 —— 不给渲染层开一个
    // 「读任意本地文件」的通道（plan S0.6）
    window.assit
      .drillPickMd()
      .then((r) => {
        if (!r) return;                    // 取消了选文件
        setParsed(r);
        // 默认全勾上没重的那些：你选这份文件本来就是想把它导进来，
        // 一条都不勾会让你在几十行里逐个点
        setPicked(new Set(r.questions.filter((q) => !q.duplicate).map((q) => q.line)));
      })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };

  const toggle = (line: number): void => {
    const n = new Set(picked);
    if (n.has(line)) n.delete(line); else n.add(line);
    setPicked(n);
  };

  const doImport = (): void => {
    setBusy(true); setErr(null);
    window.assit
      .drillImportMd({ lines: [...picked], kind: props.kind, fromRealInterview: real })
      .then((r) => { setDone(r); props.onAdded(); })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };

  const fresh = parsed?.questions.filter((q) => !q.duplicate).length ?? 0;

  return (
    <div className="drawer-backdrop" onClick={props.onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 style={{ flex: 1 }}>从 Markdown 导题</h2>
          <button onClick={props.onClose}>关闭</button>
        </div>
        <p className="faint">
          认两种写法：<b>列表项</b>，和<b>以问号结尾的整行</b>。
          二级标题变分类，三级拼成「主题 · 子主题」，代码块整块跳过。
          导进来的是你写的东西，不经过模型。
        </p>

        {err && <p className="err">{err}</p>}

        {!parsed ? (
          <div className="card">
            <button className="primary" disabled={busy} onClick={pick}>
              {busy ? '读取中…' : '选一份 Markdown 笔记'}
            </button>
            <p className="faint" style={{ marginBottom: 0 }}>
              .md / .markdown / .txt 都行。文件不会被改动。
            </p>
          </div>
        ) : done ? (
          <div className="card">
            <h2>导完了</h2>
            <p>
              收进 <b>{done.added}</b> 道
              {done.skippedDuplicates > 0 && <>，跳过 {done.skippedDuplicates} 道重复的</>}。
            </p>
            <p className="faint">
              来源记的是文件名加行号，三个月后翻到一道题还查得到它从哪来。
              可信度{real ? '是「已核实」——你说了这是真题' : '是「未核实」'}。
            </p>
            <div className="row">
              <button onClick={() => { setParsed(null); setDone(null); }}>再导一份</button>
              <button className="primary" onClick={props.onClose}>完成</button>
            </div>
          </div>
        ) : (
          <>
            <div className="card">
              <div className="row" style={{ alignItems: 'baseline' }}>
                <b style={{ flex: 1 }} className="mono">{parsed.file.split('/').pop()}</b>
                <span className="muted">认出 {parsed.questions.length} 条，其中 {fresh} 条是新的</span>
              </div>
              {parsed.skipped.length > 0 && (
                <p className="faint" style={{ marginBottom: 0 }}>
                  跳过：{parsed.skipped.map((s) => `${s.reason} ${s.count} 处`).join('，')}。
                </p>
              )}
            </div>

            {parsed.questions.length === 0 ? (
              <div className="empty">
                这份文件里一条都没认出来。<br />
                <span className="faint">
                  条目要么是列表项（- 开头），要么是以问号结尾的整行。
                </span>
              </div>
            ) : (
              <div className="card">
                <div className="row">
                  <button onClick={() => setPicked(new Set(parsed.questions.filter((q) => !q.duplicate).map((q) => q.line)))}>
                    全选新的
                  </button>
                  <button onClick={() => setPicked(new Set())}>全不选</button>
                  <div className="spacer" />
                  <span className="muted">选了 {picked.size} 条</span>
                </div>
                {parsed.questions.map((q) => (
                  <label
                    key={q.line}
                    className="chk"
                    style={{ display: 'block', padding: '5px 0', borderBottom: '1px solid var(--rule)' }}>
                    <input
                      type="checkbox"
                      disabled={q.duplicate}
                      checked={picked.has(q.line)}
                      onChange={() => toggle(q.line)} />
                    {' '}
                    {q.topic && <span className="tag">{q.topic}</span>}
                    {q.duplicate && <span className="tag warn">题库里已经有了</span>}
                    <span className={q.duplicate ? 'faint' : ''}>{q.content}</span>
                    <span className="faint"> · 第 {q.line} 行</span>
                  </label>
                ))}
              </div>
            )}

            {parsed.questions.length > 0 && (
              <div className="card">
                <label className="chk">
                  <input type="checkbox" checked={real} onChange={(e) => setReal(e.target.checked)} />
                  {' '}这份笔记记的是<b>我自己面到的真题</b>
                </label>
                <p className="faint">
                  勾了可信度就是「已核实」，复习会排得更密。
                  没面到过的题勾上去，只会让真正考过你的那些题被挤到后面。
                </p>
                <div className="row">
                  <button className="primary" disabled={busy || picked.size === 0} onClick={doImport}>
                    {busy ? '导入中…' : `收进题库（${picked.size} 条）`}
                  </button>
                  <span className="faint">
                    收进的是{props.kind === 'concept' ? '八股' : props.kind === 'algorithm' ? '算法' : '代码'}题库。
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
