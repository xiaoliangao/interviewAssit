import { useState } from 'react';
import type { TrackView } from '../../preload/index.js';

/**
 * 技术学习路线（DESIGN §9.6）。
 *
 * 和「八股 / 算法」两个提纲的分工：提纲是横切的考点清单，路线是纵向的一条路 ——
 * 你不会按「计算机网络 → 操作系统」的顺序学 Go。
 *
 * 这一页上只有三样东西，每一样都刻意不是别的：
 *
 *   - 要点：这一段要搞明白的事。点一下进题库变成一道八股题
 *   - 推荐阅读：链接。内容不进这个仓库 —— JavaGuide、卡码笔记、廖雪峰
 *     都是有版权的站，抄进来既违规又会立刻过时，链接过去反而永远是最新的
 *   - 代码练习：我写的练习任务，附带「做完之后该能答上来的追问」。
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
  const [designing, setDesigning] = useState(false);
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
            {/* 勾过的技术栈排前面并标出来，但没勾的不隐藏 ——
                「我该不该学 Go」本身常常就是你打开这一页的原因 */}
            {t.mine && <span className="faint"> ✓</span>}
            {t.due > 0 && <span className="nav-badge">{t.due}</span>}
          </button>
        ))}
        <div className="spacer" />
        <button
          title="拿你自己的一份 Markdown 笔记，让模型排出学习顺序"
          onClick={() => setDesigning(true)}>
          从 Markdown 设计一条
        </button>
      </div>

      {cur.custom && (
        <p className="sub" style={{ marginBottom: 6 }}>
          <span className="tag">自定义</span>
          这条是从你的 md 设计出来的。
          <button
            style={{ marginLeft: 8 }}
            onClick={() => {
              if (!window.confirm(`删掉「${cur.label}」这条路线？\n\n已经加进题库的题不会跟着删。`)) return;
              setPick(null);
              add(window.assit.tracksRemoveCustom(cur.id));
            }}>
            删掉这条路线
          </button>
        </p>
      )}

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
              <button onClick={() => props.onPractice(s.topic, `${s.topic} 这一段`)}>练这段</button>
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
        这些练习是<b>我出的题，不是面经真题</b>，进库后来源写着 <span className="mono">track:…</span>。
      </p>

      {designing && (
        <DesignDrawer
          onClose={() => setDesigning(false)}
          onDone={() => { setDesigning(false); props.onChanged(); }}
          onError={props.onError}
        />
      )}
    </>
  );
}

/**
 * 从一份 Markdown 笔记设计一条学习路线（drill/md-track.ts）。
 *
 * 这一步确实需要判断，所以交给模型：同一份 Redis 笔记，「该按什么顺序学、
 * 哪一段是分水岭」没有写在文件里。
 *
 * 但 reading 的链接只能从你这份文件里已经出现过的 URL 里挑。
 * 模型编一个看起来很像的文档地址，是这类任务最常见也最难发现的错误 ——
 * 地址能打开、内容却是另一回事，或者干脆 404。所以界面上要把
 * 「这份文件里有几个链接」和「丢掉了什么」都报出来。
 */
function DesignDrawer(props: {
  onClose: () => void;
  onDone: () => void;
  onError: (msg: string) => void;
}): JSX.Element {
  const [file, setFile] = useState<string | null>(null);
  const [form, setForm] = useState({ id: '', label: '', stack: '' });
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{
    label: string; stages: number; provider: string; readings: number;
    dropped: { reason: string; text: string }[];
  } | null>(null);

  const pickFile = (): void => {
    setBusy(true);
    // 和导题库共用主进程里那一份「刚选的文件」。选文件、读、解析都在那边完成
    window.assit
      .drillPickMd()
      .then((r) => { if (r) setFile(r.file); })
      .catch((e: Error) => props.onError(e.message))
      .finally(() => setBusy(false));
  };

  const design = (): void => {
    setBusy(true);
    window.assit
      .tracksDesignMd({
        id: form.id.trim(),
        label: form.label.trim(),
        stackTerms: form.stack.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean),
      })
      .then(setRes)
      .catch((e: Error) => props.onError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <div className="drawer-backdrop" onClick={props.onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 style={{ flex: 1 }}>从 Markdown 设计学习路线</h2>
          <button onClick={props.onClose}>关闭</button>
        </div>

        {res ? (
          <div className="card">
            <h2>设计好了：{res.label}</h2>
            <p>
              分成 <b>{res.stages}</b> 段，带 {res.readings} 条阅读链接。
              <span className="faint">（由 {res.provider} 排的顺序）</span>
            </p>
            {res.dropped.length > 0 && (
              <>
                <p className="faint">丢掉了这些，因为它们不在你的文件里：</p>
                <ul className="points">
                  {res.dropped.map((d, i) => (
                    <li key={i}><span className="tag warn">{d.reason}</span> {d.text}</li>
                  ))}
                </ul>
              </>
            )}
            <p className="faint">
              阅读链接只从你这份文件里出现过的 URL 里挑。模型没法在这里编一个
              看起来很像的地址 —— 那种错误能打开、内容却是另一回事。
            </p>
            <button className="primary" onClick={props.onDone}>看看这条路线</button>
          </div>
        ) : (
          <div className="card">
            <div className="row">
              <button disabled={busy} onClick={pickFile}>
                {file ? '换一份文件' : '选一份 Markdown 笔记'}
              </button>
              {file && <span className="mono faint">{file.split('/').pop()}</span>}
            </div>

            {file && (
              <>
                <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
                  <label className="field" style={{ minWidth: 130 }}>
                    <span className="flabel">路线 id *</span>
                    <input
                      placeholder="redis"
                      value={form.id}
                      onChange={(e) => setForm({ ...form, id: e.target.value })} />
                  </label>
                  <label className="field" style={{ minWidth: 150 }}>
                    <span className="flabel">显示名 *</span>
                    <input
                      placeholder="Redis"
                      value={form.label}
                      onChange={(e) => setForm({ ...form, label: e.target.value })} />
                  </label>
                  <label className="field" style={{ flex: 1, minWidth: 180 }}>
                    <span className="flabel">技术栈词（可留空）</span>
                    <input
                      placeholder="redis, 缓存"
                      value={form.stack}
                      onChange={(e) => setForm({ ...form, stack: e.target.value })} />
                  </label>
                </div>
                <p className="faint">
                  技术栈词对上你求职意向里勾的，这条路线就会排到前面去。
                </p>
                <button
                  className="primary"
                  disabled={busy || !form.id.trim() || !form.label.trim()}
                  onClick={design}>
                  {busy ? '设计中…（要调模型，慢一点）' : '设计'}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
