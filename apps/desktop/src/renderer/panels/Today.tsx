import { useEffect, useState } from 'react';
import type { DrillBoard, GuardRow, PipelineRow, ScheduleRow, TodaySummary } from '../../preload/index.js';

/**
 * 今日 = 动作清单，不是图表页。
 *
 * 每一条都必须点进去有明确下一步。M1 只做「新增高分岗位」这一张卡，
 * 外加几条真正需要你动手的提醒。放了折线图的今日页，第三天就没人开了。
 */
export function Today(props: {
  onAlerts: (n: number) => void;
  onGoJobs: () => void;
  onGoApply?: () => void;
  onGoPractice?: () => void;
  onChanged: () => void;
}): JSX.Element {
  const [data, setData] = useState<TodaySummary | null>(null);
  const [guards, setGuards] = useState<GuardRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Record<string, string>>({});
  /** 接下来两周要面的。排期是本地真源，不回读系统日历 */
  const [scheds, setScheds] = useState<ScheduleRow[]>([]);
  /** 邮件解析出来、还等着你点头的事件 */
  const [pipe, setPipe] = useState<PipelineRow[]>([]);
  const [drill, setDrill] = useState<DrillBoard | null>(null);

  const load = (): void => {
    window.assit
      .today()
      .then((d) => {
        setData(d);
        setError(null);
        props.onAlerts(d.brokenSources.length + (d.unscored > 0 ? 1 : 0));
      })
      .catch((e: Error) => setError(e.message));
    window.assit.guardList().then(setGuards).catch(() => undefined);
    window.assit.schedUpcoming(14).then(setScheds).catch(() => undefined);
    window.assit.applyPipeline().then(setPipe).catch(() => undefined);
    window.assit.drillBoard().then(setDrill).catch(() => undefined);
  };

  useEffect(load, []);

  const run = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(label);
    try {
      await fn();
      load();
      props.onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (error) return <div className="card bad"><span className="err">{error}</span></div>;
  if (!data) return <p className="spin">读取中…</p>;

  const pendingEvents = pipe.reduce((n, r) => n + r.unconfirmedEvents, 0);
  const stale = pipe.filter((r) => r.daysSince >= 14 && r.status === 'sent');

  const nothingToDo =
    data.newToday === 0 &&
    data.unscored === 0 &&
    data.brokenSources.length === 0 &&
    data.pendingAliases === 0 &&
    scheds.length === 0 &&
    pendingEvents === 0 &&
    (drill?.dueNow ?? 0) === 0;

  /** 今天 / 明天 / 周几。一个「10-08 14:00」要你自己算今天是几号 */
  const dayWord = (iso: string): string => {
    const d = new Date(iso);
    const midnight = (x: Date): number =>
      new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((midnight(d) - midnight(new Date())) / 86_400_000);
    if (days === 0) return '今天';
    if (days === 1) return '明天';
    if (days === 2) return '后天';
    return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  };
  const hhmm = (iso: string): string => {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  return (
    <>
      <div className="page-head">
        <h1>今日</h1>
      </div>
      <p className="sub">只列需要你动手的事。</p>

      {/* 日程排在最上面。「今天几点面」是唯一一件错过就没法补的事，
          而其余几张卡都是「今天不做明天做也行」。 */}
      {scheds.length > 0 && (
        <div className="card">
          <h2>接下来要面的</h2>
          <table>
            <tbody>
              {scheds.map((s) => {
                const soon = s.hoursAway >= 0 && s.hoursAway < 24;
                return (
                  <tr key={s.id} onClick={() => props.onGoApply?.()} style={{ cursor: props.onGoApply ? 'pointer' : 'default' }}>
                    <td style={{ width: 96 }}>
                      <b className={soon ? 'err' : undefined}>{dayWord(s.startAt)}</b>
                    </td>
                    <td style={{ width: 62 }} className="mono">{hhmm(s.startAt)}</td>
                    <td>
                      <span className="tag">{s.round}</span>
                      {s.company} · {s.title}
                      {s.location && <div className="faint">{s.location}</div>}
                    </td>
                    <td className="muted" style={{ width: 90 }}>
                      {s.hoursAway < 0
                        ? '进行中'
                        : s.hoursAway < 24
                          ? `${Math.round(s.hoursAway)} 小时后`
                          : `${Math.round(s.hoursAway / 24)} 天后`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="faint" style={{ marginBottom: 0 }}>
            时间存在本机，不读你的系统日历。点一行去投递页看这一场对应哪次投递。
          </p>
        </div>
      )}

      {pendingEvents > 0 && (
        <div className="card">
          <h2>{pendingEvents} 条事件等你确认</h2>
          <p className="faint" style={{ marginTop: 0 }}>
            邮件解析出来的。<b>确认之前它们不改投递状态、不进漏斗</b> ——
            一封「很遗憾」可能是另一个岗位的，所以这一步必须有人点。
          </p>
          <button className="primary" onClick={() => props.onGoApply?.()}>去投递页确认</button>
        </div>
      )}

      {stale.length > 0 && (
        <div className="card">
          <h2>{stale.length} 份投出去超过两周没动静</h2>
          <p className="faint" style={{ marginTop: 0 }}>
            「没回复」和「我没记」长得一模一样。先去看一眼是不是漏记了事件，
            确实没动静再决定要不要跟进 —— 这个工具不会替你联系 HR。
          </p>
          <table>
            <tbody>
              {stale.slice(0, 5).map((r) => (
                <tr key={r.id} onClick={() => props.onGoApply?.()} style={{ cursor: 'pointer' }}>
                  <td style={{ width: 62 }} className="num">{r.daysSince} 天</td>
                  <td>{r.company} · {r.title}</td>
                  <td className="muted" style={{ width: 90 }}>{r.channel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {drill && drill.dueNow > 0 && (
        <div className="card">
          <h2>今天该复习 {drill.dueNow} 题</h2>
          <p className="faint" style={{ marginTop: 0 }}>
            按 SM-2 排到今天的。真实面试里答错过的排最前 —— 那是有人真的拿它筛过你。
          </p>
          <button className="primary" onClick={() => props.onGoPractice?.()}>去练</button>
        </div>
      )}

      <div className="card">
        <h2>新增高分岗位</h2>
        <div className="row" style={{ alignItems: 'flex-end', gap: 20 }}>
          <div>
            <div className="big">{data.newHighScore}</div>
            <div className="muted">
              24 小时内新增且 ≥ {data.highScoreThreshold} 分
            </div>
          </div>
          <div className="faint">共新增 {data.newToday} 个</div>
          <div className="spacer" />
          <button
            disabled={busy !== null}
            onClick={() => void run('collect', () => window.assit.collect())}
          >
            {busy === 'collect' ? '采集中…' : '采集'}
          </button>
          <button
            className="primary"
            disabled={busy !== null}
            onClick={() => void run('score', () => window.assit.score())}
          >
            {busy === 'score' ? '打分中…' : '打分'}
          </button>
        </div>

        {data.topNew.length > 0 && (
          <table style={{ marginTop: 14 }}>
            <tbody>
              {data.topNew.map((j) => (
                <tr key={j.jobId} onClick={props.onGoJobs}>
                  <td className="num" style={{ width: 48 }}>
                    <span className="score">{j.finalScore}</span>
                  </td>
                  <td>
                    {j.company} · {j.title}
                    <div className="faint">
                      {[j.city, j.salaryRaw ?? '薪资未披露'].filter(Boolean).join(' · ')}
                    </div>
                  </td>
                  <td className="num">
                    {j.coverage !== null && j.coverage < 0.5 && (
                      <span className="tag warn">低置信 {Math.round(j.coverage * 100)}%</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/*
        首轮闸门是典型的「需要你动手」：系统已经替你把第一次压到 1 条了，
        接下来只有你能判断那一条对不对。放在今日而不是设置里：
        一个躺在设置页里的待办等于没有待办。
      */}
      {guards.filter((g) => g.firstRunPending && g.firstRunAttempts > 0).map((g) => (
        <div key={g.platform} className="card warn">
          <h2>{g.platform}：首轮采了 1 条，等你看一眼</h2>
          <p className="muted" style={{ margin: '0 0 10px' }}>
            一个平台第一次采集，什么都还没验证过：城市对不对、岗位类型对不对、
            拿回来的是不是你想投的那种。所以第一次<b>只开 1 页、只收 1 条</b>。
            去岗位池看那一条，确认没问题再放行；放行之后才按正常节奏跑。
          </p>
          <div className="row">
            <input
              style={{ flex: 1, minWidth: 220 }}
              placeholder="看到的是什么？（可留空，但写一句，将来出事时你会想知道当时看的是什么）"
              value={note[g.platform] ?? ''}
              onChange={(e) => setNote({ ...note, [g.platform]: e.target.value })}
            />
            <button onClick={props.onGoJobs}>先去看那一条</button>
            <button
              className="primary"
              disabled={busy !== null}
              onClick={() =>
                void run(`bless-${g.platform}`, () =>
                  window.assit.guardBless(g.platform, note[g.platform] ?? ''),
                )
              }
            >
              看过了，放行
            </button>
          </div>
        </div>
      ))}

      {guards.filter((g) => g.locked).map((g) => (
        <div key={`lock-${g.platform}`} className="card bad">
          <h2>{g.platform} 被风控挡下了，已上锁</h2>
          <p className="muted" style={{ margin: '0 0 10px' }}>
            {g.lockReason ?? g.lockKind ?? '未知原因'}
            <br />
            <b>不会自动恢复，也不会尝试绕过。</b>对方刚告诉你它注意到你了，
            这时候重试是最糟的选择。隔一阵子、换个时间，再由你手动解开。
          </p>
          <button disabled={busy !== null}
            onClick={() => void run(`unlock-${g.platform}`, () => window.assit.guardUnlock(g.platform))}>
            我知道了，解锁
          </button>
        </div>
      ))}

      {data.unscored > 0 && (
        <div className="card warn">
          <h2>{data.unscored} 个岗位还没打分</h2>
          <p className="muted" style={{ margin: '0 0 10px' }}>
            采集之后没跑过打分，或者你改了 rubric。改了规则之后旧分数不可比，
            要重算一遍才对得上账。
          </p>
          <button
            disabled={busy !== null}
            onClick={() => void run('score', () => window.assit.score())}
          >
            {busy === 'score' ? '打分中…' : '现在打分'}
          </button>
        </div>
      )}

      {data.brokenSources.length > 0 && (
        <div className="card bad">
          <h2>采集源异常</h2>
          <p className="muted" style={{ margin: '0 0 10px' }}>
            连续失败 ≥3 通常意味着对方改版了。去看一眼页面再改采集器，别硬猜结构。
          </p>
          {data.brokenSources.map((s) => (
            <div key={s.sourceId} style={{ marginBottom: 6 }}>
              <code>{s.sourceId}</code>{' '}
              <span className="tag bad">连续失败 {s.consecutiveFailures}</span>
              {s.lastError && <div className="faint mono">{s.lastError.slice(0, 160)}</div>}
            </div>
          ))}
        </div>
      )}

      {data.pendingAliases > 0 && (
        <div className="card warn">
          <h2>{data.pendingAliases} 个公司别名待确认</h2>
          <p className="muted" style={{ margin: 0 }}>
            系统按指纹把它们归并到了已有公司名下。指纹会猜错，
            而猜错的后果是两家不同的公司被合成一家、岗位去重跟着错。
            <br />
            <span className="faint">
              公司归并的人工确认界面还没做。在那之前，同一家公司的不同写法可能被当成两家。
            </span>
          </p>
        </div>
      )}

      {nothingToDo && (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            没有待办。
            {data.newToday === 0 && ' 今天还没有新岗位。去「岗位」页采集，或者粘一份进来。'}
          </p>
        </div>
      )}
    </>
  );
}
