import { useCallback, useEffect, useState } from 'react';
import type { ClaimRow, ClaimStats } from '../../preload/index.js';

/**
 * 主张确认工作台（plan-v2 A1）。
 *
 * 在这之前这一屏是只读的三列表格：`propose` 扫出来的候选主张
 * **没有任何确认入口**，要改状态得去手写 `data/facts/claims/*.json`。
 * 于是「扫仓库 → 出候选 → 确认 → 进简历」这条链路卡在倒数第二步，
 * 而那一步恰好是简历里每一条 bullet 的准入闸门。
 *
 * 一条边界，写死在界面上：**责任等级只读。**
 *
 * 「参与 / 负责模块 / 主导方案或交付」是简历上最容易膨胀、
 * 也最容易在面试里被戳破的一栏。它只能由真实面试的结果改（答砸了自动降级），
 * 或者由你在复盘页撤销那次降级。在这里放一个下拉框，
 * 等于把这个系统唯一的反向边降级成一个随手调的标签。
 */

const STATUS_TAG: Record<string, string> = {
  已确认: 'good',
  待确认: 'warn',
  已过期: 'warn',
  不采用: '',
};

const VIS_HINT: Record<string, string> = {
  public: '可以发给云端模型',
  private: '只走本地模型',
  nda: '有保密协议，只走本地模型，简历里也只能用脱敏描述',
};

export function Claims(props: { onChanged?: () => void }): JSX.Element {
  const [rows, setRows] = useState<ClaimRow[] | null>(null);
  const [stats, setStats] = useState<ClaimStats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');

  const load = useCallback(() => {
    Promise.all([window.assit.claimsList(), window.assit.claimsStats()])
      .then(([r, s]) => { setRows(r); setStats(s); setErr(null); })
      .catch((e: Error) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  const act = (p: Promise<unknown>, ok: string): void => {
    p.then(() => { setMsg(ok); setErr(null); load(); props.onChanged?.(); })
      .catch((e: Error) => setErr(e.message));
  };

  if (err && !rows) return <div className="card bad"><p className="err">{err}</p></div>;
  if (!rows) return <div className="card"><p className="spin">读取中…</p></div>;

  const pending = rows.filter((r) => r.status === '待确认');
  const rest = rows.filter((r) => r.status !== '待确认');

  const card = (c: ClaimRow): JSX.Element => {
    const isOpen = open === c.id;
    return (
      <div key={c.id} className="reccard">
        <div className="row" style={{ alignItems: 'baseline' }}>
          <span className={`tag ${STATUS_TAG[c.status] ?? ''}`}>{c.status}</span>
          {/* 只读，而且说明白为什么只读 */}
          <span className="tag" title="只能由真实面试的结果改 —— 答砸了自动降级，在「复盘」里可撤销">
            {c.level}
          </span>
          <span className="tag" title={VIS_HINT[c.visibility]}>{c.visibility}</span>
          <span style={{ flex: 1 }}>{c.sourceFact}</span>
          <button onClick={() => { setOpen(isOpen ? null : c.id); setNote(''); }}>
            {isOpen ? '收起' : '展开'}
          </button>
        </div>

        {isOpen && (
          <div style={{ marginTop: 10 }}>
            <div className="faint">简历里这条怎么写（只能动措辞，动不了责任等级）</div>
            <textarea
              rows={3}
              style={{ width: '100%', marginTop: 4 }}
              value={draft[c.id] ?? c.wording ?? ''}
              placeholder="还没写。这句会进简历，写成能扛住追问的样子"
              onChange={(e) => setDraft({ ...draft, [c.id]: e.target.value })}
            />
            <div className="row" style={{ marginTop: 6 }}>
              <button
                disabled={(draft[c.id] ?? c.wording ?? '') === (c.wording ?? '')}
                onClick={() => act(
                  window.assit.claimsSetWording(c.id, draft[c.id] ?? ''),
                  '措辞已写回文件',
                )}
              >保存措辞</button>
              <span className="faint">保存会同时写回 claims 文件 —— 文件是真源。</span>
            </div>

            <h3 className="glabel" style={{ margin: '12px 0 2px' }}>边界（团队成果 vs 我的贡献）</h3>
            <div className="jd">{c.boundary || '（空。面试官问「这块具体哪部分是你做的」时，你要现编）'}</div>

            {c.evidence && (
              <>
                <h3 className="glabel" style={{ margin: '12px 0 2px' }}>代码证据</h3>
                <div className="faint">
                  {c.evidence.repo && <>仓库 {c.evidence.repo}　</>}
                  {c.evidence.modules.length > 0 && <>模块 {c.evidence.modules.join('、')}　</>}
                  {c.evidence.authorShare !== null && (
                    <>我的改动占比 {Math.round(c.evidence.authorShare * 100)}%　</>
                  )}
                  {c.evidence.commits.length > 0 && <>{c.evidence.commits.length} 个提交</>}
                </div>
                <p className="faint" style={{ margin: '4px 0 0' }}>
                  占比只用来排序候选，<b>不用来判定责任等级</b> ——
                  一个 20 行的并发 bug 修复可能比 2000 行模板代码重要得多。
                </p>
              </>
            )}

            <h3 className="glabel" style={{ margin: '12px 0 2px' }}>复核清单（面试会追到这一层）</h3>
            <ul className="points">
              {c.details.map((d) => (
                <li key={d.key}>
                  {d.label}：{d.value ? d.value : <b className="err">还没写</b>}
                </li>
              ))}
            </ul>
            {c.pendingMetrics.length > 0 && (
              <p className="faint" style={{ margin: '4px 0 0' }}>
                指标里还标着「待补」：{c.pendingMetrics.join('、')} —— 这些数字进简历前要核实。
              </p>
            )}
            {c.riskNotes && <p className="faint">风险备注：{c.riskNotes}</p>}

            <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
              <input
                style={{ minWidth: 240, flex: 1 }}
                placeholder="为什么（会记进账本。三个月后只有这句能救你）"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              {c.status !== '已确认' && (
                <button className="primary"
                  onClick={() => act(window.assit.claimsSetStatus(c.id, '已确认', note), '已确认')}>
                  确认
                </button>
              )}
              {c.status !== '不采用' && (
                <button onClick={() => act(window.assit.claimsSetStatus(c.id, '不采用', note), '已标记不采用')}>
                  不采用
                </button>
              )}
              {c.status !== '待确认' && (
                <button onClick={() => act(window.assit.claimsSetStatus(c.id, '待确认', note), '已退回待确认')}>
                  退回待确认
                </button>
              )}
            </div>

            {c.events.length > 0 && (
              <>
                <h3 className="glabel" style={{ margin: '12px 0 2px' }}>这条主张被改过</h3>
                {c.events.slice(0, 6).map((e) => (
                  <div key={e.id} className="row" style={{ alignItems: 'baseline' }}>
                    <span className="faint mono">{e.occurredAt.slice(0, 16).replace('T', ' ')}</span>
                    <span className="faint">{e.field}</span>
                    <span>{e.from || '（空）'} → <b>{e.to}</b></span>
                    <span className="faint">{e.source}</span>
                    <span className="faint" style={{ flex: 1 }}>{e.note}</span>
                    <button onClick={() => act(window.assit.claimsUndo(e.id), '已撤销（新增了一条反向事件）')}>
                      撤销
                    </button>
                  </div>
                ))}
                <p className="faint" style={{ margin: '4px 0 0' }}>
                  撤销是<b>新增一条反向事件</b>，不是删掉旧的 —— 账本只增不改。
                </p>
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="card">
      <div className="row">
        <h2 style={{ margin: 0 }}>主张账本</h2>
        {stats && (
          <span className="faint">
            {stats.total} 条 · 可进简历 {stats.usable}
            {stats.noDetails > 0 && <> · {stats.noDetails} 条连复核清单都是空的</>}
          </span>
        )}
        <div className="spacer" />
        <button onClick={load}>刷新</button>
      </div>
      <p className="faint" style={{ marginTop: 0 }}>
        叙事性资产：你做过什么、做到什么程度。简历里每一条 bullet 都要从这里来。
        <b>责任等级在这里只读</b> —— 它只能由真实面试的结果改（答砸了自动降级），
        在「复盘」那一页可以撤销。
      </p>

      {msg && <p className="muted">{msg}</p>}
      {err && <p className="err">{err}</p>}

      {rows.length === 0 ? (
        <div className="empty">
          还没有主张。没有主张就生成不了简历 —— 先在上面接一个代码仓库扫出候选，
          或者自己写两三条。
        </div>
      ) : (
        <>
          {pending.length > 0 && (
            <>
              <h3 className="glabel" style={{ margin: '10px 0 6px' }}>
                待确认 {pending.length} 条 —— <b>确认过的才能进最终简历</b>
              </h3>
              {pending.map(card)}
            </>
          )}
          {rest.length > 0 && (
            <>
              <h3 className="glabel" style={{ margin: '14px 0 6px' }}>其余 {rest.length} 条</h3>
              {rest.map(card)}
            </>
          )}
        </>
      )}
    </div>
  );
}
