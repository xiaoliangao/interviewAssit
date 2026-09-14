import { useRef, useState } from 'react';
import { Fold } from '../Fold.js';
import type { ExplainRow, MapPreview, MapView, ModuleRow, ScanView } from '../../preload/index.js';

/**
 * 项目解析：扫描 → 选模块 → 解读 → 候选主张，外加一张代码地图。
 *
 * 在这之前这整条链路**只有命令行能走** —— 桌面端能把仓库接进来，
 * 接完就断了，而打包后的应用连终端都没有。
 *
 * 这一屏刻意把三件容易被含糊过去的事摆在明处：
 *
 *   - **解读会发给谁。** 在人点下去之前就说，而不是跑到一半报「被隐私规则挡了」。
 *   - **地图要发出去的原文。** 放宽敏感级的前提是看得见要发什么；
 *     「相信我，只有结构」和「这就是全文，你自己看」是两回事。
 *   - **占比是空的还是 0。** 压缩包算不出归因，那一栏显示「—」而不是 0% ——
 *     0% 的意思是「你一行都没写」，而真相是这份材料回答不了这个问题。
 */

const KIND_HINT = '解读会把这个模块的脱敏源码发给模型；地图只发路径和依赖关系。';

function pct(m: ModuleRow): string {
  if (m.myShare === null) return '—';
  return `${(m.myShare * 100).toFixed(0)}%`;
}

export function RepoScan(props: { fullName: string; onClaims?: () => void }): JSX.Element {
  const [scan, setScan] = useState<ScanView | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<Map<string, ExplainRow>>(new Map());
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [mapPre, setMapPre] = useState<MapPreview | null>(null);
  const [map, setMap] = useState<MapView | null>(null);
  // useRef 而不是普通对象：每次渲染都新建一个的话，点「停止」设的标志
  // 会在下一次 setState 触发的渲染里被扔掉，循环照跑不误
  const cancelled = useRef(false);

  const runScan = async (): Promise<void> => {
    setBusy('扫描中…读结构和整部 git 历史，大仓库要几秒');
    setErr(null);
    setMsg(null);
    try {
      const s = await window.assit.repomapScan(props.fullName);
      setScan(s);
      setDone(new Map());
      setMap(null);
      setMapPre(null);
      // 默认勾上「可以出候选」的那些，最多 6 个 —— 一次解读 20 个模块
      // 既慢又贵，而且你根本不会把 20 段经历都写进简历
      setPicked(new Set(s.modules.filter((m) => m.proposable).slice(0, 6).map((m) => m.path)));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const explainPicked = async (): Promise<void> => {
    if (!scan) return;
    cancelled.current = false;
    setErr(null);
    const list = [...picked];
    for (const [i, mod] of list.entries()) {
      if (cancelled.current) {
        setMsg(`已停在第 ${i} 个。已经解读完的那些照样能用 —— 直接生成候选主张就行。`);
        break;
      }
      setBusy(`解读 ${mod}（${i + 1}/${list.length}）…`);
      try {
        const r = await window.assit.repomapExplain(props.fullName, mod);
        setDone((prev) => new Map(prev).set(mod, r));
      } catch (e) {
        setErr(`${mod}：${(e as Error).message}`);
        break;
      }
    }
    setBusy(null);
  };

  const propose = async (): Promise<void> => {
    setBusy('生成候选主张…');
    setErr(null);
    try {
      const r = await window.assit.repomapPropose(props.fullName);
      setMsg(
        `生成了 ${r.proposed} 条候选主张，状态都是「待确认」，进不了最终 PDF。` +
          (r.boundaryTodo ? '压缩包算不出归因，每条的「边界」都要你自己补 —— 补之前它进不了最终简历。' : ''),
      );
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const previewMap = async (): Promise<void> => {
    setErr(null);
    try {
      setMapPre(await window.assit.repomapMapPreview(props.fullName));
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const buildMap = async (skeletonOnly: boolean): Promise<void> => {
    setBusy(skeletonOnly ? '生成骨架图…' : '生成地图…要调一次模型');
    setErr(null);
    try {
      setMap(await window.assit.repomapMap(props.fullName, skeletonOnly));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const toggle = (p: string): void => {
    setPicked((prev) => {
      const n = new Set(prev);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
  };

  if (!scan) {
    return (
      <div style={{ marginTop: 8 }}>
        <button className="primary" disabled={!!busy} onClick={() => void runScan()}>
          扫描并解析…
        </button>
        <span className="faint" style={{ marginLeft: 8 }}>
          先算结构和归因，<b>不调模型</b>。
        </span>
        {busy && <p className="spin">{busy}</p>}
        {err && <p className="err">{err}</p>}
      </div>
    );
  }

  const explainedCount = done.size;

  return (
    <div style={{ marginTop: 10 }}>
      <div className="row">
        <b>
          结构 {scan.files} 文件 / {scan.moduleCount} 模块
        </b>
        <span className="faint">
          {scan.attribution === 'unavailable' ? (
            <span className="tag warn">压缩包 · 归因不可用</span>
          ) : (
            <>
              归因 <b>{scan.myCommits}</b> / {scan.totalCommits} 个提交是你的
              {scan.headSha && <code className="mono"> {scan.headSha.slice(0, 8)}</code>}
            </>
          )}
        </span>
        <div className="spacer" />
        <button onClick={() => void runScan()} disabled={!!busy}>
          重扫
        </button>
      </div>

      {scan.diagnostics.map((d) => (
        <p key={d} className="err" style={{ fontSize: 12 }}>
          ⚠ {d}
        </p>
      ))}

      {/* 解读走哪条路 —— 在人点下去之前说 */}
      <p className="faint" style={{ margin: '6px 0' }}>
        {scan.route.ok ? (
          <>
            解读走 <b>{scan.route.provider}</b>
            {scan.route.model && <> · {scan.route.model}</>}
            {scan.route.kind === 'local' && <span className="tag good" style={{ marginLeft: 6 }}>本机</span>}
          </>
        ) : (
          <span className="err">
            {scan.route.privacy ? '这个仓库的代码走不了云端模型：' : '没有可用的模型：'}
            {scan.route.reason}
          </span>
        )}
      </p>

      <table>
        <thead>
          <tr>
            <th style={{ width: 28 }} />
            <th>模块</th>
            <th className="num">文件</th>
            <th className="num">我的提交</th>
            <th className="num" title="我改的行数占该模块全部改动的比例。只用于排序，不判定责任等级">
              占比
            </th>
            <th className="num">其他作者</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {scan.modules.map((m) => {
            const r = done.get(m.path);
            return (
              <tr key={m.path}>
                <td>
                  <input
                    type="checkbox"
                    checked={picked.has(m.path)}
                    disabled={!!busy || !scan.route.ok}
                    onChange={() => toggle(m.path)}
                    title={KIND_HINT}
                  />
                </td>
                <td>
                  <code className="mono">{m.path}</code>
                  {m.proposable && <span className="tag good" style={{ marginLeft: 6 }}>可出候选</span>}
                  {r && (
                    <div className="faint">
                      {r.role ?? '模型没能从代码里推出职责'} · {r.claims} 个候选要点 · {r.questions} 个追问题
                      {r.discarded.length > 0 && (
                        <span className="tag warn" style={{ marginLeft: 4 }}>
                          丢弃 {r.discarded.length} 条无证据结论
                        </span>
                      )}
                    </div>
                  )}
                </td>
                <td className="num">{m.fileCount}</td>
                <td className="num">{m.myCommits || '—'}</td>
                <td className="num" title={m.myShare === null ? '压缩包没有提交历史，这个问题回答不了' : ''}>
                  {pct(m)}
                </td>
                <td className="num">{m.otherAuthors || (m.myCommits ? '只有你' : '—')}</td>
                <td className="num">{r && <span className="tag good">已解读</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="row" style={{ marginTop: 10 }}>
        <button
          className="primary"
          disabled={!!busy || picked.size === 0 || !scan.route.ok}
          onClick={() => void explainPicked()}
        >
          解读选中的 {picked.size} 个模块
        </button>
        <button disabled={!!busy || explainedCount === 0} onClick={() => void propose()}>
          生成候选主张（{explainedCount} 个模块）
        </button>
        {props.onClaims && explainedCount > 0 && (
          <button onClick={props.onClaims}>去主张工作台确认 →</button>
        )}
      </div>

      {busy && (
        <p className="spin">
          {busy}
          <button
            style={{ marginLeft: 8 }}
            onClick={() => {
              cancelled.current = true;
              void window.assit.tasksCancel('repo-scan');
              void window.assit.tasksCancel('repo-map');
            }}
          >
            停止
          </button>
          <span className="faint" style={{ marginLeft: 6 }}>
            {/* 说准：杀不掉已经发出去的那次请求 */}
            在下一个模块开始前生效
          </span>
        </p>
      )}
      {msg && <p className="muted">{msg}</p>}
      {err && <p className="err">{err}</p>}

      {/* ── 代码地图 ─────────────────────────────────────────────────
          折起来：多数时候你进这一屏是为了出候选主张，地图是顺带的。
          默认铺开会让下面那张模块表被挤出视野。 */}
      <Fold
        id="repo-map"
        title="代码地图"
        hint="模块、依赖、归因画成一张图。自包含 HTML，双击就开"
      >
        <div className="row">
          <div className="spacer" />
          <button disabled={!!busy} onClick={() => void buildMap(true)}>
            只要骨架图（不调模型）
          </button>
          <button disabled={!!busy} onClick={() => void previewMap()}>
            看看要发什么…
          </button>
        </div>

        {mapPre && (
          <div style={{ marginTop: 8 }}>
            <p className="faint" style={{ margin: '0 0 4px' }}>
              仓库敏感级 <b>{mapPre.visibility}</b>
              {mapPre.relaxed && (
                <>
                  ，地图这一层单独放宽到 <b>{mapPre.mapVisibility}</b>
                  <span className="tag warn" style={{ marginLeft: 4 }}>已放宽</span>
                </>
              )}
              　{mapPre.route.ok ? `走 ${mapPre.route.provider}` : '走不通'}
　{mapPre.payloadBytes} 字节
            </p>
            <p className="faint" style={{ margin: '0 0 6px' }}>
              下面是<b>会原样发出去的全部内容</b>。没有函数体、没有签名、没有注释 ——
              但路径和模块名本身也可能带着内部代号，自己看过再发。
            </p>
            <pre className="jd" style={{ maxHeight: 220, overflow: 'auto', fontSize: 11 }}>
              {mapPre.payload}
            </pre>
            <button
              className="primary"
              disabled={!!busy || !mapPre.route.ok}
              onClick={() => void buildMap(false)}
            >
              就发这些，生成地图
            </button>
          </div>
        )}

        {map && (
          <div style={{ marginTop: 8 }}>
            <p className="muted" style={{ margin: '0 0 4px' }}>
              {map.nodes} 个模块 · {map.edges} 条依赖
              {map.explained ? (
                <>
                  {' · '}解读自 <b>{map.provider}</b>
                  {map.cacheHit && ' · 命中缓存'}
                  {map.repaired && <span className="tag warn" style={{ marginLeft: 4 }}>跑过一轮修复</span>}
                </>
              ) : (
                <span className="tag" style={{ marginLeft: 6 }}>
                  骨架图 · 没调模型
                </span>
              )}
            </p>
            {map.unidentified.length > 0 && (
              <p className="faint" style={{ margin: '0 0 4px' }}>
                {map.unidentified.length} 个模块没能识别职责。看不出来就是看不出来 ——
                结构和归因照样是真的，缺的只是一句「它是干什么的」。
              </p>
            )}
            {(map.dropped.nodes.length > 0 || map.dropped.edges.length > 0 || map.dropped.sources.length > 0) && (
              <p className="faint" style={{ margin: '0 0 4px' }}>
                校验器丢掉了模型编的内容：
                {map.dropped.nodes.length > 0 && ` ${map.dropped.nodes.length} 个不存在的模块`}
                {map.dropped.edges.length > 0 && ` ${map.dropped.edges.length} 条不存在的依赖`}
                {map.dropped.sources.length > 0 && ` ${map.dropped.sources.length} 条核不过的文件引用`}
                。图上不会出现它们。
              </p>
            )}
            <button onClick={() => void window.assit.repomapOpenMap(props.fullName)}>打开地图</button>
          </div>
        )}
      </Fold>
    </div>
  );
}
