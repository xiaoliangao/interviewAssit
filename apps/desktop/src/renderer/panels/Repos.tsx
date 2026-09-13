import { useCallback, useEffect, useState } from 'react';
import type { RepoStatus } from '../../preload/index.js';

/**
 * 代码仓库接入（DESIGN §5.5）。
 *
 * 在这之前，桌面端**根本没有接入仓库的入口** —— 唯一的办法是手写
 * `data/facts/repos.yaml`，而打包后的应用连命令行都没有。
 * 项目解析、候选主张、代码证据整条链路因此在界面上无从开始。
 *
 * 这一屏刻意把两件事摆在最显眼的位置：
 *
 *   - **归因命中数。** authors 填错的后果是扫描「成功」、没有任何报错、
 *     一条候选主张都出不来。「按你填的身份匹配到 0 个提交」必须自己跳出来。
 *   - **visibility。** 它决定这个仓库的代码能不能发给云端模型，是硬约束不是标签。
 *     默认 private，放宽是一次明确的点击。
 */

const VIS: { value: 'public' | 'private' | 'nda'; label: string; hint: string }[] = [
  { value: 'public', label: '公开', hint: '开源仓库。代码可以发给云端模型' },
  { value: 'private', label: '私有', hint: '公司或个人私有代码。只走本地模型' },
  { value: 'nda', label: 'NDA', hint: '有保密协议。只走本地模型，简历里也只能用脱敏描述' },
];

const SPLIT = /[、,，\s]+/;

export function Repos(): JSX.Element {
  const [rows, setRows] = useState<RepoStatus[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    window.assit.reposList()
      .then((r) => { setRows(r); setErr(null); })
      .catch((e: Error) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  const addLocal = async (): Promise<void> => {
    const dir = await window.assit.pickDir({ title: '选择一个代码仓库目录' });
    if (!dir) return;
    setBusy('登记中…');
    try {
      await window.assit.reposAddLocal({ localPath: dir, visibility: 'private' });
      setMsg(`已接入 ${dir}`);
      load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  const clone = async (): Promise<void> => {
    if (!ref.trim()) return;
    // 完整克隆（归因要读全部历史），大仓库可能要几分钟
    setBusy('克隆中…大仓库要几分钟，完整历史是归因用的');
    setErr(null);
    try {
      const r = await window.assit.reposClone({ ref: ref.trim(), visibility: 'private' });
      setMsg(r.alreadyThere ? `${r.fullName} 本地已经有了，直接登记` : `已克隆 ${r.fullName} → ${r.localPath}`);
      setRef('');
      load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  const patch = async (fullName: string, p: Record<string, unknown>): Promise<void> => {
    try { await window.assit.reposSet(fullName, p); load(); }
    catch (e) { setErr((e as Error).message); }
  };

  return (
    <div className="card">
      <h2>代码仓库</h2>
      <p className="faint" style={{ marginTop: 0 }}>
        主张的证据从这里来：<code>git log</code> 算出哪些代码是你写的，和模块边界求交，
        得到的那块正好就是「团队成果 vs 我的贡献」。<b>只接你手选的 3–5 个</b> ——
        全量接的结果是一堆你自己都不想写进简历的候选。
      </p>

      <div className="row">
        <input
          className="full"
          style={{ minWidth: 280 }}
          placeholder="https://github.com/org/name 或 org/name"
          value={ref}
          onChange={(e) => setRef(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void clone(); }}
        />
        <button className="primary" disabled={!!busy || !ref.trim()} onClick={() => void clone()}>克隆并接入</button>
        <button disabled={!!busy} onClick={() => void addLocal()}>选本地目录…</button>
      </div>
      <p className="faint" style={{ margin: '6px 0 0' }}>
        私有仓库用你本机<b>已经登录过</b>的凭据（<code>gh auth login</code> 或 git 的 credential helper）。
        这个应用不碰、不存、也不转发 token —— 所以带用户名或 token 的地址会被直接拒绝。
      </p>

      {busy && <p className="spin">{busy}</p>}
      {msg && <p className="muted">{msg}</p>}
      {err && <p className="err">{err}</p>}

      <div style={{ marginTop: 12 }}>
        {rows === null ? (
          <p className="spin">读取中…</p>
        ) : rows.length === 0 ? (
          <div className="empty">还没有接入仓库。接一个，才有候选主张可确认。</div>
        ) : (
          rows.map((r) => (
            <div key={r.full_name} className="repo">
              <div className="row">
                <b>{r.full_name}</b>
                {!r.exists && <span className="tag bad">路径不存在</span>}
                {r.exists && !r.isGit && <span className="tag bad">不是 git 仓库</span>}
                <div className="spacer" />
                <select
                  value={r.visibility}
                  onChange={(e) => void patch(r.full_name, { visibility: e.target.value })}
                  title={VIS.find((v) => v.value === r.visibility)?.hint}
                >
                  {VIS.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
                </select>
                <button onClick={() => { void window.assit.reposRemove(r.full_name).then(load); }}>移除</button>
              </div>
              <div className="path">{r.local_path}</div>

              {r.isGit && (
                <>
                  <div className={r.myCommits === 0 ? 'attrib zero' : 'attrib'}>
                    归因：<b>{r.myCommits}</b> / {r.totalCommits} 个提交是你的
                  </div>
                  <div className="row" style={{ marginTop: 4 }}>
                    <span className="faint">我的 git 身份</span>
                    <input
                      className="full"
                      style={{ minWidth: 240 }}
                      placeholder="you@company.com、you@gmail.com"
                      defaultValue={r.authors.join('、')}
                      onBlur={(e) => {
                        const authors = e.target.value.split(SPLIT).map((x) => x.trim()).filter(Boolean);
                        if (authors.join('') !== r.authors.join('')) void patch(r.full_name, { authors });
                      }}
                    />
                  </div>
                  {r.myCommits === 0 && (
                    <p className="faint" style={{ margin: '4px 0 0' }}>
                      一个都没匹配上 —— 归因结果会是空的，扫描不会报错但一条候选主张都出不来。
                      {r.identities.length > 0 && (
                        <> 这个仓库里最活跃的身份：
                          {r.identities.slice(0, 4).map((i) => (
                            <button
                              key={i.identity}
                              className="pick"
                              style={{ marginLeft: 4 }}
                              onClick={() => {
                                const email = /<([^>]+)>/.exec(i.identity)?.[1] ?? i.identity;
                                void patch(r.full_name, { authors: [...r.authors, email] });
                              }}
                            >+ {i.identity}（{i.commits}）</button>
                          ))}
                        </>
                      )}
                    </p>
                  )}
                </>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
