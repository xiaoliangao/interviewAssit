import { useState } from 'react';
import type { TrackView } from '../../preload/index.js';

/**
 * 技术学习路线（DESIGN §9.6）。
 *
 * 和「八股 / 算法」两个提纲的分工：提纲是横切的考点清单，路线是**纵向的一条路** ——
 * 你不会按「计算机网络 → 操作系统」的顺序学 Go。
 *
 * 这一页上只有三样东西，每一样都刻意不是别的：
 *
 *   - **要点**：这一段要搞明白的事。点一下进题库变成一道八股题
 *   - **推荐阅读**：链接。**内容不进这个仓库** —— JavaGuide、卡码笔记、廖雪峰
 *     都是有版权的站，抄进来既违规又会立刻过时，链接过去反而永远是最新的
 *   - **代码练习**：我写的练习任务，附带「做完之后该能答上来的追问」。
 *     那几条追问才是重点 —— 面试问的从来不是你写没写过，是你为什么这么写
 */

const DIFF: Record<string, { label: string; cls: string }> = {
  easy: { label: '简单', cls: 'good' },
  medium: { label: '中等', cls: 'warn' },
  hard: { label: '困难', cls: 'bad' },
};

export function Tracks(props: {
  tracks: TrackView[] | null;
  onChanged: () => void;
  onPractice: (topic: string, label: string) => void;
  onError: (msg: string) => void;
}): JSX.Element {
  const [pick, setPick] = useState<string | null>(null);
  const tracks = props.tracks;
  if (!tracks) return <p className="spin">读取中…</p>;
  const cur = tracks.find((t) => t.id === (pick ?? tracks[0]?.id)) ?? tracks[0];
  if (!cur) return <div className="empty">还没有路线。</div>;

  const add = (fn: Promise<unknown>): void => {
    fn.then(props.onChanged).catch((e: Error) => props.onError(e.message));
  };

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        {tracks.map((t) => (
          <button key={t.id} className={t.id === cur.id ? 'primary' : ''} onClick={() => setPick(t.id)}>
            {t.label}
            {/* 勾过的技术栈排前面并标出来，但没勾的**不隐藏** ——
                「我该不该学 Go」本身常常就是你打开这一页的原因 */}
            {t.mine && <span className="faint"> ✓</span>}
            {t.due > 0 && <span className="nav-badge">{t.due}</span>}
          </button>
        ))}
      </div>

      <p className="sub" style={{ marginBottom: 14 }}>
        {cur.note}
        {cur.inLibrary > 0
          ? <>　题库里这条路线下有 {cur.inLibrary} 题{cur.due > 0 && <>，今天到期 {cur.due}</>}。</>
          : <>　这条路线你还<b>一道题都没有</b>。</>}
      </p>

      {cur.stages.map((s, i) => (
        <div key={s.stageId} className="card">
          <div className="row" style={{ alignItems: 'baseline' }}>
            <h2 style={{ margin: 0 }}>
              <span className="faint">{i + 1}.</span> {s.title}
            </h2>
            {s.due > 0 && <span className="tag bad">{s.due} 到期</span>}
            {s.weak > 0 && <span className="tag warn">{s.weak} 没答上来过</span>}
            <div className="spacer" />
            <span className="faint">
              {s.inLibrary === 0 ? '题库里还没有这一段' : `题库 ${s.inLibrary} 题（练习 ${s.coding}）`}
            </span>
            {s.inLibrary > 0 && (
              <button onClick={() => props.onPractice(s.topic, `${s.topic} · 练这段`)}>练这段</button>
            )}
          </div>

          <h3 className="glabel" style={{ margin: '10px 0 4px' }}>要搞明白的事</h3>
          <ul className="points">
            {s.pointList.map((p, pi) => (
              <li key={p}>
                {p}
                <button
                  className="pick"
                  style={{ marginLeft: 6 }}
                  title="加进题库当八股题。这是提纲条目，不是面经原题"
                  onClick={() => add(window.assit.tracksAddPoint(cur.id, s.stageId, pi))}
                >+ 题库</button>
              </li>
            ))}
          </ul>

          <h3 className="glabel" style={{ margin: '12px 0 4px' }}>
            推荐阅读 <span className="faint">（第三方站点，内容不在本机）</span>
          </h3>
          <div className="row">
            {s.reading.map((r) => (
              <a
                key={r.url}
                href="#"
                onClick={(e) => { e.preventDefault(); void window.assit.openExternal(r.url); }}
              >
                {r.site} · {r.title}
              </a>
            ))}
          </div>

          <h3 className="glabel" style={{ margin: '12px 0 4px' }}>代码练习</h3>
          {s.exerciseList.map((ex) => {
            const added = s.addedExercises.includes(ex.id);
            return (
              <div key={ex.id} className="reccard">
                <div className="row" style={{ alignItems: 'baseline' }}>
                  <span className={`tag ${DIFF[ex.difficulty]?.cls ?? ''}`}>
                    {DIFF[ex.difficulty]?.label ?? ex.difficulty}
                  </span>
                  <span style={{ flex: 1 }}>{ex.task}</span>
                  <button
                    disabled={added}
                    onClick={() => add(window.assit.tracksAddExercise(cur.id, s.stageId, ex.id))}
                  >{added ? '已在题库' : '加进题库'}</button>
                </div>
                <div className="faint" style={{ marginTop: 6 }}>做完要能答上来：</div>
                <ul className="points">{ex.checks.map((c) => <li key={c}>{c}</li>)}</ul>
              </div>
            );
          })}
        </div>
      ))}

      <p className="faint" style={{ margin: '4px 0 24px' }}>
        路线里的练习是<b>我出的题，不是面经真题</b> —— 进题库后来源写着 <span className="mono">track:…</span>，
        和你自己面到的题分得清清楚楚，复习权重也不一样。
      </p>
    </>
  );
}
