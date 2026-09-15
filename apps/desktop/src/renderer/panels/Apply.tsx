import { useCallback, useEffect, useState } from 'react';
import type {
  ApplicationProvenance,
  AppSnapshot,
  FunnelBucket,
  PipelineRow,
  QueuedJob,
  ScheduleRow,
  TimelineEntry,
} from '../../preload/index.js';

const ROUNDS = ['笔试', '一面', '二面', '三面', 'HR 面', '终面', '其他'];

/**
 * 投递管线（DESIGN §7.1）。
 *
 * 这一屏刻意不能从这里投递。它记录你已经投出去的那一次，并把当时
 * 发出的四份东西冻结下来。一个「点一下就投」的按钮会让这个工具变成
 * 另一种东西 —— 那条线在 §13.1。
 *
 * ## 但「投出去」不是终点
 *
 * 在补上时间线之前，这一屏只能走到第一步：记下「我投了」，然后就停在
 * 「已投」上再也动不了。对方回没回、约没约面、什么时候拒的，全都没有
 * 地方记 —— 而那几件事才是你隔两周会回来看的。那个「N 条待确认」的
 * 标签尤其糟：它明示有东西等你处理，屏幕上却没有可点的东西。
 */

const DIMS: { id: 'score' | 'channel' | 'role' | 'version'; label: string }[] = [
  { id: 'score', label: '按分数段' },
  { id: 'channel', label: '按渠道' },
  { id: 'role', label: '按职能' },
  // 唯一一个你能据此改自己做法的维度：渠道和职能是外部条件，简历是你手里的
  { id: 'version', label: '按简历版本' },
];

/**
 * 事件类型的中文名。词表是封闭的（apply/index.ts），这里只负责翻译 ——
 * 多一个少一个都会让某条投递从漏斗里消失，所以不在这边自己加。
 */
const EVENT_LABEL: Record<string, string> = {
  sent: '投出',
  acknowledged: '自动回执',
  replied: '有人回了',
  screening: '初筛',
  assessment: '笔试 / 测评',
  interview: '面试',
  offer: 'offer',
  rejected: '被拒',
  withdrawn: '我撤回了',
};

const EVENT_HINT: Record<string, string> = {
  acknowledged: '系统自动回的「我们收到了」。不算有人看过',
  replied: '有人真的回了，但还没说下一步',
  withdrawn: '你自己不投了。和被拒分开记，否则复盘时分不清',
};

/** datetime-local 要的是本地时间字面量，不是 ISO —— toISOString 会差一个时区 */
function localNow(): string {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function when(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/**
 * 日期时间输入，外加一句中文回显。
 *
 * 原生 `datetime-local` 的显示格式跟的是**操作系统区域**，Electron 的
 * `--lang` 管不住它。这台机器是 zh_SG，于是它渲染成 `15/09/2026` ——
 * 日/月/年。在一个全中文的界面上，`09/10` 到底是 9 月 10 号还是 10 月 9 号
 * 没人能确定，而这正是填面试时间的地方。
 *
 * 不自己造日期选择器（原生那个好用），只是把选中的值再用中文说一遍。
 * 歧义出现在「我刚才选的是哪天」这一刻，就在这一刻消除它。
 */
function WhenInput(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  style?: React.CSSProperties;
}): JSX.Element {
  const d = props.value ? new Date(props.value) : null;
  const ok = d && !Number.isNaN(d.getTime());
  return (
    <label className="field" style={props.style}>
      <span className="flabel">{props.label}</span>
      <input type="datetime-local" value={props.value} onChange={(e) => props.onChange(e.target.value)} />
      <span className="faint">
        {ok
          ? `${d!.getFullYear()} 年 ${d!.getMonth() + 1} 月 ${d!.getDate()} 日 ${WEEK[d!.getDay()]} ` +
            `${String(d!.getHours()).padStart(2, '0')}:${String(d!.getMinutes()).padStart(2, '0')}`
          : '还没选'}
      </span>
    </label>
  );
}

export function Apply(props: { onOpenJob?: (jobId: string) => void }): JSX.Element {
  const [rows, setRows] = useState<PipelineRow[] | null>(null);
  const [dim, setDim] = useState<'score' | 'channel' | 'role' | 'version'>('score');
  const [buckets, setBuckets] = useState<FunnelBucket[]>([]);
  const [queue, setQueue] = useState<QueuedJob[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [snap, setSnap] = useState<AppSnapshot | null>(null);
  const [events, setEvents] = useState<TimelineEntry[]>([]);
  const [prov, setProv] = useState<ApplicationProvenance | null>(null);
  const [types, setTypes] = useState<string[]>([]);
  const [scheds, setScheds] = useState<ScheduleRow[]>([]);
  const [sch, setSch] = useState({ round: '一面', at: '', location: '' });
  const [draft, setDraft] = useState({ type: 'replied', at: localNow(), detail: '' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    window.assit.applyPipeline().then(setRows).catch((e: Error) => setError(e.message));
    window.assit.queueList().then(setQueue).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    window.assit.applyEventTypes().then((t) => setTypes(t.filter((x) => x !== 'sent'))).catch(() => undefined);
  }, []);
  useEffect(() => {
    window.assit.applyFunnel(dim).then(setBuckets).catch(() => undefined);
  }, [dim, rows]);

  /** 抽屉里三块内容各来自一个调用。只要有一块动了就三块一起重取，省得对不上 */
  const loadDetail = useCallback((id: string) => {
    window.assit.applySnapshot(id).then(setSnap).catch((e: Error) => setError(e.message));
    window.assit.applyEvents(id).then(setEvents).catch((e: Error) => setError(e.message));
    window.assit.applyProvenance(id).then(setProv).catch(() => setProv(null));
    window.assit.schedFor(id).then(setScheds).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!openId) { setSnap(null); setEvents([]); setProv(null); setScheds([]); return; }
    loadDetail(openId);
  }, [openId, loadDetail]);

  const act = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      if (openId) loadDetail(openId);
      // 事件会改状态，管线表和漏斗跟着变
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const addEvent = (): void => {
    if (!openId) return;
    void act('add', async () => {
      await window.assit.applyAddEvent({
        applicationId: openId,
        type: draft.type,
        occurredAt: new Date(draft.at).toISOString(),
        detail: draft.detail.trim() || undefined,
      });
      setDraft({ type: 'replied', at: localNow(), detail: '' });
    });
  };

  const maxSent = Math.max(1, ...buckets.map((b) => b.sent));
  const pending = rows?.reduce((n, r) => n + r.unconfirmedEvents, 0) ?? 0;

  return (
    <>
      <div className="page-head">
        <h1>投递管线</h1>
        <span className="muted">{rows ? `${rows.length} 条` : ''}</span>
      </div>
      <p className="sub">
        这一屏不投递，只记录你已经投出去的那一次，把当时发出的简历、JD、话术和表单冻结下来。
        点开一条能看到它之后发生了什么。
      </p>

      {error && <p className="err">{error}</p>}

      {/* 空着也显示。一个只在有内容时才出现的卡片是找不到的 ——
          你得先知道它存在，才会去岗位池里往里放东西 */}
      <div className="card">
        <div className="row">
          <h2 style={{ margin: 0, flex: 1 }}>待投队列</h2>
          {queue.length > 0 && (
            <span className="muted">{queue.filter((q) => !q.applied).length} 个没投</span>
          )}
        </div>
        {queue.length === 0 ? (
          <p className="faint" style={{ margin: 0 }}>
            空的。在<b>岗位池</b>里点开一个岗位 → <b>「加入待投」</b>，它会出现在这里。
            这一层的用处是：筛过一遍的短名单留到明天，不用每天早上重筛。
          </p>
        ) : (
          <>
          <p className="faint" style={{ marginTop: 0 }}>
            你已经筛过一遍的短名单。按入队顺序排，<b>不按分数重排</b> ——
            放进来的时候你已经做过一次判断了。
          </p>
          <table>
            <tbody>
              {queue.map((q) => (
                <tr key={q.jobId}>
                  <td style={{ width: 52 }} className="num">
                    <span className="score">{q.score ?? '—'}</span>
                  </td>
                  <td>
                    {q.applied
                      ? <span className="tag good">已投</span>
                      : <span className="tag">待投</span>}
                    {q.company} · {q.title}
                    {q.city && <span className="muted"> · {q.city}</span>}
                    {q.note && <div className="faint">{q.note}</div>}
                  </td>
                  <td className="muted" style={{ width: 96 }}>{q.queuedAt.slice(5, 10)} 入队</td>
                  <td style={{ width: 130 }}>
                    {props.onOpenJob && !q.applied && (
                      <button onClick={() => props.onOpenJob?.(q.jobId)}>去投</button>
                    )}
                    <button
                      disabled={busy !== ''}
                      onClick={() => void act('unqueue', () => window.assit.queueRemove(q.jobId))}>
                      移出
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="faint" style={{ marginBottom: 0 }}>
            投完不自动出队 —— 出队是一个你看得见的动作，否则「这个到底投没投」
            又得回岗位池里找。
          </p>
          </>
        )}
      </div>

      <div className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>漏斗</h2>
          {DIMS.map((d) => (
            <button key={d.id} className={dim === d.id ? 'primary' : ''} onClick={() => setDim(d.id)}>
              {d.label}
            </button>
          ))}
        </div>
        {buckets.length === 0 ? (
          <p className="faint" style={{ marginBottom: 0 }}>还没有投递记录。</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>分组</th>
                <th className="num">投出</th>
                <th className="num">回复</th>
                <th className="num">面试</th>
                <th className="num">offer</th>
                <th>回复率</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((b) => (
                <tr key={b.key} style={{ cursor: 'default' }}>
                  <td>{b.label}</td>
                  <td className="num">
                    <div className="bar" style={{ width: `${(b.sent / maxSent) * 100}%` }} />
                    {b.sent}
                  </td>
                  <td className="num">{b.replied}</td>
                  <td className="num">{b.interviewed}</td>
                  <td className="num">{b.offered}</td>
                  <td>
                    {b.replyRate === null ? (
                      <span className="faint" title="样本少于 5，比率没有信息量">样本不足</span>
                    ) : (
                      <b>{Math.round(b.replyRate * 100)}%</b>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="faint" style={{ marginBottom: 0 }}>
          样本少于 5 不给比率。<b>3 投 1 回不是 33%，是「还不知道」</b>，
          而那个数字会让你真的据此改策略。
        </p>
      </div>

      <div className="card">
        <div className="row">
          <h2 style={{ margin: 0, flex: 1 }}>投递记录</h2>
          {pending > 0 && (
            <span className="tag warn">{pending} 条事件待确认 · 点开那一行处理</span>
          )}
        </div>
        {rows === null ? (
          <p className="spin">读取中…</p>
        ) : rows.length === 0 ? (
          <div className="empty">
            还没有投递记录。<b>在岗位池里点开一个岗位 → 「我已投递」</b>，
            当时发出的简历、JD、话术、表单会一起冻结。
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>投出时间</th>
                <th className="num">天前</th>
                <th className="num">分数</th>
                <th>状态</th>
                <th>公司与职位</th>
                <th>渠道</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} onClick={() => setOpenId(r.id)}>
                  <td className="muted">{when(r.sentAt)}</td>
                  <td className="num">{r.daysSince}</td>
                  <td className="num"><span className="score">{r.finalScore ?? '—'}</span></td>
                  <td>
                    {/* 状态就是最后一条已确认事件的类型，所以和上面用同一份译名 */}
                    <span className="tag">{EVENT_LABEL[r.status] ?? r.status}</span>
                    {r.unconfirmedEvents > 0 && (
                      <span className="tag warn" title="邮件解析出来的事件，要你点过才算数">
                        {r.unconfirmedEvents} 条待确认
                      </span>
                    )}
                  </td>
                  <td>{r.company} · {r.title}</td>
                  <td className="muted">{r.channel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {openId && (
        <div className="drawer-backdrop" onClick={() => setOpenId(null)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="row">
              <h2 style={{ flex: 1 }}>这次投递</h2>
              <button onClick={() => setOpenId(null)}>关闭</button>
            </div>

            <div className="card">
              <h2>什么时候面</h2>
              {scheds.length === 0 ? (
                <p className="faint">还没排。约到面试之后在这里记一场，今日页就会提醒你。</p>
              ) : (
                <div className="tl">
                  {scheds.map((s) => (
                    <div key={s.id} className={`tl-row${s.status === 'cancelled' ? ' dropped' : ''}`}>
                      <div className="tl-when">
                        {when(s.startAt)}
                        <div className="faint">{s.durationMin} 分钟</div>
                      </div>
                      <div className="tl-what">
                        <b>{s.round}</b>
                        {s.status === 'cancelled' && <span className="tag">已取消</span>}
                        {s.status === 'confirmed' && s.hoursAway >= 0 && s.hoursAway < 48 && (
                          <span className="tag warn">{Math.round(s.hoursAway)} 小时后</span>
                        )}
                        {s.location && <div className="faint">{s.location}</div>}
                        {s.status === 'confirmed' && (
                          <div className="row" style={{ marginTop: 4 }}>
                            <button
                              disabled={busy !== ''}
                              onClick={() => {
                                const v = window.prompt('改到什么时候？（本地时间，如 2026-10-08 14:00）');
                                if (!v?.trim()) return;
                                const iso = new Date(v.trim().replace(' ', 'T')).toISOString();
                                void act('move', () => window.assit.schedMove(s.id, iso));
                              }}>
                              改期
                            </button>
                            <button
                              disabled={busy !== ''}
                              onClick={() => {
                                const why = window.prompt('为什么取消？（可留空）') ?? undefined;
                                void act('cancel', () => window.assit.schedCancel(s.id, why));
                              }}>
                              取消
                            </button>
                            {/* 导出 .ics 交给系统日历接管导入。写进哪个日历由你在那边选 ——
                                一个悄悄往你工作日历里塞条目的工具，第一次塞错你就不会再信它 */}
                            <button
                              disabled={busy !== ''}
                              title="生成 .ics 并交给系统日历，导入哪个日历由你选"
                              onClick={() => void act('ics', () => window.assit.schedIcs(s.id))}>
                              加进系统日历
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="row fieldrow" style={{ flexWrap: 'wrap' }}>
                <label className="field" style={{ minWidth: 110 }}>
                  <span className="flabel">哪一轮</span>
                  <select value={sch.round} onChange={(e) => setSch({ ...sch, round: e.target.value })}>
                    {ROUNDS.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
                <WhenInput
                  label="什么时候"
                  value={sch.at}
                  onChange={(v) => setSch({ ...sch, at: v })}
                  style={{ minWidth: 210 }} />
                <label className="field" style={{ flex: 1, minWidth: 170 }}>
                  <span className="flabel">地点 / 会议链接</span>
                  <input
                    value={sch.location}
                    placeholder="腾讯会议 123-456-789"
                    onChange={(e) => setSch({ ...sch, location: e.target.value })} />
                </label>
                <button
                  className="primary"
                  disabled={busy !== '' || !sch.at}
                  onClick={() => {
                    if (!openId) return;
                    void act('sched', async () => {
                      await window.assit.schedAdd({
                        applicationId: openId,
                        round: sch.round,
                        // datetime-local 是本地字面量，这里换算成带偏移的绝对时刻 ——
                        // 核心层只收确定的时间，含糊的一律拦掉
                        startAt: new Date(sch.at).toISOString(),
                        location: sch.location.trim() || undefined,
                      });
                      setSch({ round: '一面', at: '', location: '' });
                    });
                  }}>
                  排一场
                </button>
              </div>
              <p className="faint" style={{ marginBottom: 0 }}>
                时间存在本机，<b>.ics 只是导出物</b>。改期沿用同一个日历条目，
                不会在日历里多出一条。
              </p>
            </div>

            <div className="card">
              <h2>发生了什么</h2>
              {events.length === 0 ? (
                <p className="faint">还没有事件。</p>
              ) : (
                <div className="tl">
                  {events.map((e) => (
                    <div
                      key={e.id}
                      className={`tl-row${e.rejectedAt ? ' dropped' : ''}${e.isCurrent ? ' current' : ''}`}>
                      <div className="tl-when">
                        {when(e.occurredAt)}
                        {e.recordedAt.slice(0, 10) !== e.occurredAt.slice(0, 10) && (
                          <div className="faint" title="进库时间和发生时间不是一回事">
                            {when(e.recordedAt)} 记下
                          </div>
                        )}
                      </div>
                      <div className="tl-what">
                        <b>{EVENT_LABEL[e.type] ?? e.type}</b>
                        {e.isCurrent && <span className="tag good">当前状态</span>}
                        {e.rejectedAt && <span className="tag">已驳回</span>}
                        {!e.confirmed && !e.rejectedAt && <span className="tag warn">待确认</span>}
                        <span
                          className={`tag${e.externalEvidence ? ' good' : ''}`}
                          title={e.externalEvidence
                            ? '外部留下的痕迹，有据可查'
                            : '你自己记的。可能对，但没有旁证'}>
                          {e.sourceLabel}
                        </span>
                        {e.detail && <div className="faint">{e.detail}</div>}
                        {/* 确认过的面试事件还没排期时，就地排一场。
                            sourceEventId 上有唯一索引 —— 同一封约面邮件被重新扫到
                            或者你重复点一次，都不会在日历里长出第二场 */}
                        {e.type === 'interview' && e.confirmed && !e.rejectedAt
                          && !scheds.some((s) => s.sourceEventId === e.id) && (
                          <div className="row" style={{ marginTop: 4 }}>
                            <button
                              disabled={busy !== ''}
                              onClick={() => {
                                if (!openId) return;
                                const v = window.prompt(
                                  '这一场什么时候？（本地时间，如 2026-10-08 14:00）',
                                  e.occurredAt.slice(0, 16).replace('T', ' '),
                                );
                                if (!v?.trim()) return;
                                const iso = new Date(v.trim().replace(' ', 'T')).toISOString();
                                void act('sched-from-event', () =>
                                  window.assit.schedAdd({
                                    applicationId: openId,
                                    round: '一面',
                                    startAt: iso,
                                    sourceEventId: e.id,
                                  }),
                                );
                              }}>
                              排这一场
                            </button>
                            <span className="faint">这条事件还没有对应的排期</span>
                          </div>
                        )}
                        {!e.confirmed && !e.rejectedAt && (
                          <div className="row" style={{ marginTop: 4 }}>
                            <button
                              className="primary"
                              disabled={busy !== ''}
                              onClick={() => void act('confirm', () => window.assit.applyConfirmEvent(e.id))}>
                              就是这样
                            </button>
                            <button
                              disabled={busy !== ''}
                              onClick={() => void act('reject', () => window.assit.applyRejectEvent(e.id))}>
                              不是这条投递
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <p className="faint">
                被驳回的也留在这儿并标出来。一封信从界面上彻底消失的话，
                下次看到同一封你还是不知道自己当初判断过什么。
                状态按<b>发生时间</b>归约，所以补一条更早的事件不会让进度倒退。
              </p>

              <div className="row fieldrow" style={{ flexWrap: 'wrap' }}>
                <label className="field" style={{ minWidth: 150 }}>
                  <span className="flabel">补一条</span>
                  <select value={draft.type} onChange={(ev) => setDraft({ ...draft, type: ev.target.value })}>
                    {types.map((t) => (
                      <option key={t} value={t}>{EVENT_LABEL[t] ?? t}</option>
                    ))}
                  </select>
                </label>
                <WhenInput
                  label="什么时候"
                  value={draft.at}
                  onChange={(v) => setDraft({ ...draft, at: v })}
                  style={{ minWidth: 210 }} />
                <label className="field" style={{ flex: 1, minWidth: 180 }}>
                  <span className="flabel">备注（可不写）</span>
                  <input
                    value={draft.detail}
                    placeholder="HR 说下周约一面"
                    onChange={(ev) => setDraft({ ...draft, detail: ev.target.value })} />
                </label>
                <button className="primary" disabled={busy !== ''} onClick={addEvent}>
                  {busy === 'add' ? '记下…' : '记下来'}
                </button>
              </div>
              {EVENT_HINT[draft.type] && (
                <p className="faint" style={{ marginBottom: 0 }}>{EVENT_HINT[draft.type]}</p>
              )}
            </div>

            {prov && (
              <div className="card">
                <h2>这次投递是谁批的</h2>
                {!prov.approval ? (
                  <p className="faint" style={{ marginBottom: 0 }}>
                    这条记录早于授权凭据，没有留下批准主体。旧数据缺什么就显示缺什么，
                    不在这里补一个看起来完整的值。
                  </p>
                ) : (
                  <>
                    <div className="comp">
                      <span className="name">谁</span>
                      <span className="val">{prov.approval.actor}</span>
                      <span className="muted">{prov.approval.gesture}</span>
                    </div>
                    <div className="comp">
                      <span className="name">什么时候</span>
                      <span className="val" />
                      <span className="muted">{when(prov.approval.approvedAt)}</span>
                    </div>
                    <div className="comp">
                      <span className="name">材料</span>
                      <span className="val">
                        {prov.materialsMatch
                          ? <span className="tag good">对得上</span>
                          : <span className="tag warn">对不上</span>}
                      </span>
                      <span className="muted">
                        {prov.materialsMatch
                          ? '发出去的就是当初批准的那一份'
                          : prov.mismatch.join('；')}
                      </span>
                    </div>
                    <p className="faint" style={{ marginBottom: 0 }}>
                      对不上通常不是有人动了手脚，更可能是先批准后又换了一份简历。
                      但这件事必须看得见 —— 一条不核对材料的授权，记的只是
                      「有人在某个时刻点过一个按钮」。
                    </p>
                  </>
                )}
              </div>
            )}

            {!snap ? (
              <p className="spin">读取中…</p>
            ) : (
              <>
                <div className="card">
                  <h2>当时发出的</h2>
                  <div className="comp">
                    <span className="name">简历</span>
                    <span className="val">{snap.hasResume ? `${Math.round(snap.resumeBytes / 1024)} KB` : '—'}</span>
                    <span className="muted">
                      {snap.hasResume ? '投递时实际发出的那一份，不是「当前版本」' : '文件读不到了'}
                    </span>
                  </div>
                  <div className="comp">
                    <span className="name">话术</span>
                    <span className="val" />
                    <span className="muted">{snap.greeting ?? <span className="faint">没有</span>}</span>
                  </div>
                  {snap.forms.map((f, i) => (
                    <div key={i} className="comp">
                      <span className="name">表单</span>
                      <span className="val faint">{f.domain}</span>
                      <span className="mono faint">{JSON.stringify(f.data).slice(0, 240)}</span>
                    </div>
                  ))}
                </div>
                <div className="card">
                  <h2>投递时的 JD</h2>
                  <p className="faint" style={{ marginTop: 0 }}>
                    岗位上线的 JD 可能早改了。面试准备要基于<b>你投递时看到的那份</b>。
                  </p>
                  <div className="jd">{snap.jd ?? '(存档读不到了)'}</div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
