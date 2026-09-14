import { useCallback, useEffect, useState } from 'react';
import type { GhRepo, GhStatus, RepoStatus } from '../../preload/index.js';
import { RepoScan } from './RepoScan.js';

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

export function Repos(props: { onClaims?: () => void } = {}): JSX.Element {
  const [rows, setRows] = useState<RepoStatus[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  // 从自己的 GitHub 里挑，而不是手打地址
  const [gh, setGh] = useState<GhRepo[] | null>(null);
  const [ghSt, setGhSt] = useState<GhStatus | null>(null);
  const [pat, setPat] = useState('');
  const [patOpen, setPatOpen] = useState(false);
  // 一次只展开一个 —— 每个展开的仓库都挂着一次扫描会话，同时开几个
  // 只会让「我刚才在解读哪个」变成一个要靠猜的问题
  const [open, setOpen] = useState<string | null>(null);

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

  const pickFromGithub = async (): Promise<void> => {
    setBusy('读取你的 GitHub 仓库…');
    try {
      const st = await window.assit.reposGhStatus();
      setGhSt(st);
      if (!st.available) { setGh(null); return; }
      setGh(await window.assit.reposGhList());
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  const saveToken = async (): Promise<void> => {
    if (!pat.trim()) return;
    setBusy('验证 token…');
    setErr(null);
    try {
      // 存之前先验一次：一个存下来才发现无效的 token，
      // 会让人在「为什么列不出仓库」上浪费半小时
      const r = await window.assit.reposGhSaveToken(pat.trim());
      setPat('');
      setPatOpen(false);
      setMsg(`已存进系统钥匙串，身份：${r.login}`);
      await pickFromGithub();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  const importZip = async (): Promise<void> => {
    const file = await window.assit.pickFile({
      title: '选择代码压缩包（不超过 20MB）',
      extensions: ['zip', 'gz', 'tgz'],
    });
    if (!file) return;
    setBusy('解压并登记…');
    setErr(null);
    try {
      const r = await window.assit.reposImportArchive({ file, visibility: 'private' });
      setMsg(`已导入 ${r.fullName}（${r.files} 个文件）。压缩包没有提交历史，只能出结构和解读。`);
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
        主张的证据从这里来。<b>只接你手选的 3–5 个</b>，全量接会扫出一堆你自己都不想写的候选。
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
        <button disabled={!!busy} onClick={() => void pickFromGithub()}>从我的 GitHub 选…</button>
        <button disabled={!!busy} onClick={() => void addLocal()}>选本地目录…</button>
        <button disabled={!!busy} onClick={() => void importZip()}>上传压缩包…</button>
      </div>
      <p className="faint" style={{ margin: '6px 0 0' }}>
        私有仓库走你本机已登录的 <code>gh</code> 或 git 凭据。<b>token 不经手、不落盘</b>，
        带 token 的地址会被拒绝。
      </p>

      {ghSt && <GhTier st={ghSt} onOpenPat={() => setPatOpen(true)} onForget={() => {
        void window.assit.reposGhForgetToken().then(() => { setMsg('已从钥匙串删除。'); void pickFromGithub(); });
      }} />}

      {patOpen && (
        <div className="card" style={{ background: 'var(--surface-2)' }}>
          <div className="row">
            <input
              className="full"
              style={{ minWidth: 320 }}
              type="password"
              placeholder="github_pat_… 或 ghp_…"
              value={pat}
              onChange={(e) => setPat(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void saveToken(); }}
            />
            <button className="primary" disabled={!!busy || !pat.trim()} onClick={() => void saveToken()}>
              验证并存入钥匙串
            </button>
            <button onClick={() => { setPat(''); setPatOpen(false); }}>取消</button>
          </div>
          <p className="faint" style={{ margin: '6px 0 0' }}>
            在 <a href="#" onClick={(e) => { e.preventDefault(); void window.assit.openExternal('https://github.com/settings/personal-access-tokens'); }}>
            github.com/settings/personal-access-tokens</a> 建一个<b>细粒度</b> token：
            Repository access 只勾你要接进来的那几个，权限给到 <code>Contents: Read-only</code> 就够了。
          </p>
          <p className="faint" style={{ margin: '4px 0 0' }}>
            {/* 说清楚我们怎么存、以及不存的情况 —— 这是用户判断要不要给 token 的依据 */}
            token <b>只写进系统钥匙串</b>，不进数据库、不进配置文件、不进日志，
            界面也读不回来（只能删了重填）。钥匙串用不了时<b>拒绝保存</b>，不会退成明文。
          </p>
        </div>
      )}
      {gh && (
        <div className="card" style={{ background: 'var(--surface-2)' }}>
          <div className="row">
            <b>你的仓库（{gh.length}）</b>
            <div className="spacer" />
            <button onClick={() => setGh(null)}>收起</button>
          </div>
          <table>
            <tbody>
              {gh.map((r) => (
                <tr key={r.fullName} style={{ cursor: 'default' }}>
                  <td>
                    <b>{r.fullName}</b>
                    {r.isPrivate && <span className="tag" style={{ marginLeft: 6 }}>私有</span>}
                    {r.language && <span className="tag" style={{ marginLeft: 4 }}>{r.language}</span>}
                    {r.description && <div className="faint">{r.description}</div>}
                  </td>
                  <td className="num faint">{r.updatedAt.slice(0, 10)}</td>
                  <td className="num">
                    {r.imported ? (
                      <span className="tag good">已接入</span>
                    ) : (
                      <button
                        disabled={!!busy}
                        onClick={() => {
                          setBusy(`克隆 ${r.fullName}…`);
                          void window.assit
                            .reposClone({ ref: r.fullName, visibility: r.isPrivate ? 'private' : 'public' })
                            .then((x) => { setMsg(`已接入 ${x.fullName}`); load(); void pickFromGithub(); })
                            .catch((e: Error) => setErr(e.message))
                            .finally(() => setBusy(null));
                        }}
                      >接入</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {busy && (
        <p className="spin">
          {busy}
          {/* 克隆一个大仓库要几分钟，中途改主意是常态 */}
          <button style={{ marginLeft: 8 }} onClick={() => { void window.assit.tasksCancel('clone'); void window.assit.tasksCancel('import-archive'); }}>
            取消
          </button>
        </p>
      )}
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
                {r.source === 'archive' && <span className="tag warn">压缩包 · 不可归因</span>}
                {!r.exists && <span className="tag bad">路径不存在</span>}
                {r.exists && !r.isGit && r.source !== 'archive' && <span className="tag bad">不是 git 仓库</span>}
                <div className="spacer" />
                <select
                  value={r.visibility}
                  onChange={(e) => void patch(r.full_name, { visibility: e.target.value })}
                  title={VIS.find((v) => v.value === r.visibility)?.hint}
                >
                  {VIS.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
                </select>
                <button
                  className={open === r.full_name ? 'primary' : undefined}
                  disabled={!r.exists}
                  onClick={() => setOpen(open === r.full_name ? null : r.full_name)}
                >
                  {open === r.full_name ? '收起' : '解析…'}
                </button>
                <button onClick={() => { void window.assit.reposRemove(r.full_name).then(load); }}>移除</button>
              </div>
              <div className="path">{r.local_path}</div>

              {r.source === 'archive' && (
                <p className="faint" style={{ margin: '6px 0 0' }}>
                  压缩包没有提交历史，<b>做不了归因</b>：能得到结构和解读，
                  但「哪些代码是你写的」要你自己在主张的「边界」里写。
                </p>
              )}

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
                      一个都没匹配上，归因会是空的。
                      {r.identities.length > 0 && (
                        <> 这个仓库里最活跃的：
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

              {open === r.full_name && <RepoScan fullName={r.full_name} onClaims={props.onClaims} />}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/**
 * 当前走的是哪一档，以及这一档看不看得到私有仓库。
 *
 * 「只列出了公开仓库」这件事必须自己跳出来说 —— 否则人会以为自己那个
 * 私有项目不见了，然后去查是不是同步坏了，而真相是这一档本来就看不到。
 */
function GhTier(props: { st: GhStatus; onOpenPat: () => void; onForget: () => void }): JSX.Element {
  const { st } = props;
  const TIER: Record<string, { label: string; note: string; good: boolean }> = {
    gh: { label: 'GitHub CLI', note: '凭据留在 gh 那边，这个应用不碰、不存、也不转发', good: true },
    pat: { label: '个人访问令牌', note: 'token 在系统钥匙串里', good: true },
    anonymous: { label: '匿名', note: '没有任何凭据，只看得到公开仓库', good: false },
    none: { label: '不可用', note: '', good: false },
  };
  const t = TIER[st.tier]!;
  return (
    <div style={{ margin: '6px 0' }}>
      <div className="row">
        <span className={t.good ? 'tag good' : 'tag warn'}>{t.label}</span>
        {st.login && <b>{st.login}</b>}
        {st.canSeePrivate ? (
          <span className="faint">公开 + 私有仓库都能列</span>
        ) : (
          <span className="tag warn">看不到私有仓库</span>
        )}
        <div className="spacer" />
        {st.hasToken ? (
          <button onClick={props.onForget}>从钥匙串删除 token</button>
        ) : (
          <button disabled={st.keychain === 'none'} onClick={props.onOpenPat}>
            粘一个 token…
          </button>
        )}
      </div>
      {t.note && <p className="faint" style={{ margin: '2px 0 0' }}>{t.note}</p>}
      {st.reason && <p className={st.available ? 'faint' : 'err'} style={{ margin: '2px 0 0', whiteSpace: 'pre-wrap' }}>{st.reason}</p>}
      {st.keychain === 'none' && !st.hasToken && (
        <p className="err" style={{ margin: '2px 0 0' }}>
          系统钥匙串用不了，所以存不了 token（<b>不会退化成明文</b>）。
          Linux 装一下 <code>libsecret-tools</code>，或者改用 gh。
        </p>
      )}
      {st.rateRemaining !== null && st.rateRemaining < 15 && (
        <p className="faint" style={{ margin: '2px 0 0' }}>
          GitHub 这小时还剩 {st.rateRemaining} 次调用。
        </p>
      )}
    </div>
  );
}
