import { useCallback, useEffect, useState } from 'react';
import type { AppContext } from '../preload/index.js';
import { ThemeSwitch } from './Theme.js';
import {
  IconApply, IconDrill, IconFacts, IconInterview, IconJobs,
  IconPractice, IconReview, IconSettings, IconToday,
} from './icons.js';
import { Apply } from './panels/Apply.js';
import { Drill } from './panels/Drill.js';
import { Facts } from './panels/Facts.js';
import { Practice } from './panels/Practice.js';
import { Review } from './panels/Review.js';
import { Settings } from './panels/Settings.js';
import { Interview } from './panels/Interview.js';
import { JobPool } from './panels/JobPool.js';
import { Today } from './panels/Today.js';

type PanelId =
  | 'today' | 'jobs' | 'apply' | 'facts'
  | 'practice' | 'review'
  | 'settings';

/**
 * 侧栏分两段，不是把七八个平级项排成一列。
 *
 * 分段的依据是你在哪个阶段用它，不是功能相似度：
 *   投递 —— 找岗位、记投递、备好简历。目标是「今天投出去几份」。
 *   面试 —— 练题和复习在「练习」，一场面试的录音与逐题在「面经」。
 *          目标是「下一场别栽在同一个地方」。
 * 「今日」不属于任何一段，它是每天的入口。
 *
 * 设置钉在最底下，和上面隔开：它一天点不到一次，但必须随时找得到。
 * 混在功能项里只会占掉一个视线最先扫到的位置。
 */
export function App(): JSX.Element {
  const [panel, setPanel] = useState<PanelId>('today');
  const [ctx, setCtx] = useState<AppContext | null>(null);
  const [ctxError, setCtxError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState(0);
  const [recording, setRecording] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // 每点一次加一，Facts 据此重新跳转（同一项连点两次也要响应）
  const [jumpToMissing, setJumpToMissing] = useState(0);
  // 待投队列上点「去投」：跳到岗位页并直接展开那一个
  const [jumpJob, setJumpJob] = useState<string | null>(null);

  const loadCtx = useCallback(() => {
    window.assit
      .context()
      .then((c) => {
        setCtx(c);
        setCtxError(null);
      })
      .catch((e: Error) => setCtxError(e.message));
  }, []);

  useEffect(loadCtx, [loadCtx, reloadKey]);

  const refreshAll = useCallback(() => setReloadKey((k) => k + 1), []);

  const item = (
    id: PanelId,
    label: string,
    Icon: (p: { className?: string }) => JSX.Element,
    badge?: JSX.Element | null,
  ): JSX.Element => (
    <button className={`nav-item ${panel === id ? 'active' : ''}`} onClick={() => setPanel(id)}>
      <Icon className="nav-icon" />
      <span className="nav-label">{label}</span>
      {badge}
    </button>
  );

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">知履 <span>ZhiLV</span></div>
        <nav>
          {item('today', '今日', IconToday, alerts > 0 ? <span className="nav-badge">{alerts}</span> : null)}

          <div className="nav-section">投递</div>
          {item('jobs', '岗位', IconJobs)}
          {item('apply', '投递', IconApply)}
          {item('facts', '简历', IconFacts,
            ctx && !ctx.factsOk ? <span className="nav-badge">{ctx.factsErrors}</span> : null)}

          {/*
            两个入口，不是四个。

            原来这里是 练习 / 题库 / 录音 / 复盘，而它们其实是两件事：
              - 题库和练习都是「我还要不要再练这道题」，只是一个由系统排期、
                一个由你自己挑。拆成两个 tab 的结果是同一批题在两处露面，
                而你得先想清楚「今天该去哪一个」。
              - 录音和复盘都是「这场面试发生了什么」。数据层早就连着
                （interview_sessions.recording_id），只有界面把它们劈开了：
                你在一个 tab 录音，在另一个 tab 记题，屏幕上没有任何东西
                把它们连起来。
          */}
          <div className="nav-section">面试</div>
          {item('practice', '练习', IconPractice)}
          {/* 录制中的红点提到这一层：忘了它在录是个事故（DESIGN §13.3），
              而录音现在收在面经里面，红点不能跟着一起收起来 */}
          {item('review', '面经', IconReview,
            recording ? <span className="rec-dot" title="正在录制" /> : null)}
        </nav>

        <div className="sidebar-foot">
          {/*
            这里只留一件需要你行动的事。其余都在设置页里 ——
            一个你每天都看见但几乎从不需要的角落，不该用来显示版本号。
          */}
          {ctxError ? (
            <span className="err">{ctxError}</span>
          ) : ctx && !(ctx.factsOk && ctx.rubricVersion) ? (
            <button
              className="todo"
              onClick={() => {
                if (ctx.factsOk) { setPanel('settings'); return; }
                setPanel('facts');
                setJumpToMissing((n) => n + 1);
              }}
            >
              {!ctx.factsOk && (
                <div><span className="tag bad">{ctx.factsErrors}</span> 项必填还没写</div>
              )}
              {!ctx.rubricVersion && <div><span className="tag bad">!</span> 打分规则不可用</div>}
              <div className="faint">{ctx.factsOk ? '去设置' : '跳到第一项'}</div>
            </button>
          ) : null}

          <button
            className={`nav-item settings-item ${panel === 'settings' ? 'active' : ''}`}
            onClick={() => setPanel('settings')}
          >
            <IconSettings className="nav-icon" />
            <span className="nav-label">设置</span>
          </button>

          <ThemeSwitch />
        </div>
      </aside>

      <main className="main">
        {ctx && !ctx.rubricVersion && (
          <div className="card bad">
            <h2>还没有打分规则</h2>
            <p className="muted">
              岗位仍然可以入库，只是<b>没有分数</b>。
              {ctx.rubricError && (
                <><br /><span className="faint">（现有规则读不了：{ctx.rubricError.slice(0, 160)}）</span></>
              )}
            </p>
            <button
              className="primary"
              onClick={() => {
                void window.assit
                  .factsEnsure(['rubric', 'profile'])
                  .then(() => { refreshAll(); setPanel('facts'); });
              }}
            >
              建一份默认规则，然后去填我的信息
            </button>
          </div>
        )}

        {panel === 'today' && (
          <Today
            key={`t${reloadKey}`}
            onAlerts={setAlerts}
            onGoJobs={() => setPanel('jobs')}
            onGoApply={() => setPanel('apply')}
            onGoPractice={() => setPanel('practice')}
            onChanged={refreshAll}
          />
        )}
        {panel === 'jobs' && (
          <JobPool
            key={`j${reloadKey}`}
            onChanged={refreshAll}
            openJobId={jumpJob}
            onOpened={() => setJumpJob(null)}
          />
        )}
        {/*
          面试录音刻意不带 key={reloadKey}：其它面板重挂一次只是重新查一遍库，
          这一个重挂会把正在进行的录音打断。
        */}
        {panel === 'apply' && (
          <Apply
            key={`a${reloadKey}`}
            onOpenJob={(id) => { setJumpJob(id); setPanel('jobs'); }}
          />
        )}

        {panel === 'facts' && <Facts key={`f${reloadKey}`} onChanged={refreshAll} jumpToMissing={jumpToMissing} />}
        {panel === 'practice' && <Practice key={`p${reloadKey}`} />}
        {panel === 'review' && <Review key={`r${reloadKey}`} onRecordingChange={setRecording} />}
        {panel === 'settings' && <Settings ctx={ctx} />}
      </main>
    </div>
  );
}
