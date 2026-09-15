import { useCallback, useEffect, useState } from 'react';
import { Fold } from '../Fold.js';
import type {
  AppContext, ConnectionTest, MailScanResult, MailStatus, PipelineRow, ProviderView, SettingsView,
} from '../../preload/index.js';

/**
 * 设置 —— 就一件事：把模型 API 配起来。
 *
 * 上一版这里还铺着任务路由表、隐私约束清单、版本号。全都只能看不能改，
 * 结果是唯一需要你动手的那件事（填 key）淹在一堆解释文字中间。
 * 解释挪到它该在的地方（各面板的说明、DESIGN），这一页只留操作。
 *
 * 两条不做成开关的东西仍然在，但缩成一行提示：
 *   - 能处理的最高敏感级由 base_url 推导（回环地址才算本机）
 *   - 面试录音的转写永远只走本机
 * 它们不是偏好，是事实。做成开关的结果是某天赶时间时调一下，然后忘掉。
 */

const PRESETS: { label: string; id: string; protocol: 'openai' | 'anthropic'; baseUrl: string; model: string }[] = [
  { label: 'DeepSeek', id: 'deepseek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  { label: '通义千问', id: 'qwen', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { label: 'Kimi', id: 'kimi', protocol: 'openai', baseUrl: 'https://api.moonshot.cn', model: 'moonshot-v1-8k' },
  { label: '智谱 GLM', id: 'zhipu', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-plus' },
  { label: 'OpenAI', id: 'openai', protocol: 'openai', baseUrl: 'https://api.openai.com', model: 'gpt-4o' },
  { label: 'Anthropic', id: 'anthropic', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-5' },
  { label: '本机（LM Studio）', id: 'lmstudio', protocol: 'openai', baseUrl: 'http://127.0.0.1:1234', model: '' },
  { label: '本机（Ollama）', id: 'ollama-api', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5-coder:7b' },
];

const TASK_LABELS: Record<string, string> = {
  code_analysis: '代码解析',
  resume_rewrite: '简历改写',
  jd_extract: 'JD 抽取',
  interview_chat: '面试追问',
  question_answer: '题目解答',
  email_classify: '邮件分类',
};

const BLANK: ProviderView = {
  id: '',
  label: '',
  protocol: 'openai',
  baseUrl: '',
  model: '',
  enabled: true,
};

export function Settings(props: { ctx: AppContext | null }): JSX.Element {
  const [s, setS] = useState<SettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ProviderView | null>(null);
  /** 新输入的 key。null = 这一栏没动过，保留钥匙串里已有的 */
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [test, setTest] = useState<ConnectionTest | null>(null);
  const [models, setModels] = useState<{ models: string[]; note: string } | null>(null);

  const load = useCallback(() => {
    window.assit.settings().then(setS).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const open = (p: ProviderView | null, preset?: (typeof PRESETS)[number]): void => {
    setEditing(
      p ??
        (preset
          ? { ...BLANK, id: preset.id, label: preset.label, protocol: preset.protocol, baseUrl: preset.baseUrl, model: preset.model }
          : { ...BLANK }),
    );
    setKey(null);
    setTest(null);
    setModels(null);
  };

  const save = async (): Promise<void> => {
    if (!editing) return;
    setBusy('save');
    try {
      await window.assit.providerSave(editing, key);
      setKey(null);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const dirty = key !== null;

  return (
    <>
      <div className="page-head">
        <h1>设置</h1>
        <div className="spacer" />
        <button onClick={load}>刷新</button>
      </div>
      <p className="sub">配模型 API。改简历、拆 JD、出追问都要用它。不配也能用，只是那几处会停在「没有可用模型」。</p>

      {error && <p className="err">{error}</p>}
      {s?.configError && <div className="card bad"><b>配置文件读不了</b><div className="faint">{s.configError}</div></div>}

      {s && s.keychain === 'none' && (
        <div className="card warn">
          <b>找不到系统钥匙串，API key 存不进去。</b>
          <div className="faint" style={{ marginTop: 4 }}>
            <b>不会退化成写文件。</b>明文 key 落在磁盘上，会跟着备份、网盘、发给别人排查的日志一起出去。
            Linux 装一下 libsecret 再回来。
          </div>
        </div>
      )}

      <div className="card">
        <div className="row">
          <h2 style={{ flex: 1, margin: 0 }}>接入点</h2>
          <select
            value=""
            onChange={(e) => {
              const p = PRESETS.find((x) => x.label === e.target.value);
              if (p) open(null, p);
            }}
          >
            <option value="">从模板新建…</option>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.label}>{p.label}</option>
            ))}
          </select>
          <button onClick={() => open(null)}>手动新建</button>
        </div>

        {!s ? (
          <p className="spin">读取中…</p>
        ) : s.providers.length === 0 ? (
          <div className="empty">
            还没有配任何接入点。<b>从模板新建</b>挑一个，填上 key 就能用。
          </div>
        ) : (
          <table>
            <thead>
              <tr><th>名称</th><th>协议</th><th>模型</th><th>key</th><th>敏感级</th><th>用在哪</th></tr>
            </thead>
            <tbody>
              {s.providers.map((p) => (
                <tr key={p.id} onClick={() => open(p)}>
                  <td>
                    {p.enabled ? '' : <span className="tag">停用</span>}
                    {p.label || p.id}
                    <div className="faint">{p.baseUrl}</div>
                  </td>
                  <td className="muted">{p.protocol}</td>
                  <td className="muted">{p.model || <span className="tag warn">没填</span>}</td>
                  <td>
                    {p.hasKey ? <span className="faint mono">{p.keyHint}</span>
                      : p.kind === 'local' ? <span className="faint">本机不需要</span>
                      : <span className="tag warn">缺</span>}
                  </td>
                  <td>
                    <span className={`tag ${p.kind === 'local' ? 'good' : ''}`}>
                      {p.kind === 'local' ? '本机，可处理 nda' : '云端，只能 public'}
                    </span>
                  </td>
                  <td className="faint">
                    {p.usedFor && p.usedFor.length > 0
                      ? p.usedFor.map((t) => TASK_LABELS[t] ?? t).join('、')
                      : <span className="faint">没有任务首选它</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <p className="faint" style={{ marginBottom: 0 }}>
          最高敏感级<b>由地址推导，没有开关</b>：只有 127.0.0.1 / localhost 算本机，
          才拿得到私有代码和 NDA 内容。局域网那台不算。
        </p>
      </div>

      {editing && (
        <div className="drawer-backdrop" onClick={() => setEditing(null)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="row">
              <h2 style={{ flex: 1 }}>{editing.id ? editing.label || editing.id : '新建接入点'}</h2>
              <button onClick={() => setEditing(null)}>关闭</button>
            </div>

            <div className="form-grid">
              <label>名称</label>
              <input value={editing.label} placeholder="给自己看的，如「深度求索」"
                onChange={(e) => setEditing({ ...editing, label: e.target.value })} />

              <label>标识 *</label>
              <input value={editing.id} placeholder="deepseek（小写英文，存好后不要改）"
                disabled={Boolean(s?.providers.some((p) => p.id === editing.id))}
                onChange={(e) => setEditing({ ...editing, id: e.target.value })} />

              <label>协议 *</label>
              <select value={editing.protocol}
                onChange={(e) => setEditing({ ...editing, protocol: e.target.value as 'openai' | 'anthropic' })}>
                <option value="openai">OpenAI 兼容（大多数都是这个）</option>
                <option value="anthropic">Anthropic</option>
              </select>

              <label>地址 *</label>
              <input value={editing.baseUrl} placeholder="https://api.deepseek.com"
                onChange={(e) => setEditing({ ...editing, baseUrl: e.target.value })} />

              <label>模型 *</label>
              <div className="row">
                <input style={{ flex: 1 }} value={editing.model} placeholder="deepseek-chat"
                  onChange={(e) => setEditing({ ...editing, model: e.target.value })} />
                <button
                  disabled={busy !== '' || dirty}
                  onClick={() => {
                    setBusy('models');
                    void window.assit.providerModels(editing)
                      .then(setModels)
                      .catch((e: Error) => setError(e.message))
                      .finally(() => setBusy(''));
                  }}
                >
                  {busy === 'models' ? '探测中…' : '探测模型'}
                </button>
              </div>

              <label>API key</label>
              <input
                type="password"
                value={key ?? ''}
                placeholder={editing.hasKey ? `已配（${editing.keyHint}），留空就不动它` : '粘贴 key'}
                onChange={(e) => setKey(e.target.value)}
              />

              <label>启用</label>
              <div>
                <input type="checkbox" checked={editing.enabled}
                  onChange={(e) => setEditing({ ...editing, enabled: e.target.checked })} />
                <span className="faint" style={{ marginLeft: 6 }}>停用后不进路由链，配置和 key 都留着</span>
              </div>
            </div>

            <p className="faint">
              key 只进<b>系统钥匙串</b>。存完这一页也读不回原文，只看得到尾四位。
            </p>

            {models && (
              <div className="card" style={{ background: 'var(--bg)' }}>
                {models.models.length === 0 ? (
                  <span className="faint">{models.note}</span>
                ) : (
                  <>
                    <div className="faint" style={{ marginBottom: 6 }}>探到 {models.models.length} 个，点一个填进去：</div>
                    <div className="row" style={{ maxHeight: 160, overflow: 'auto' }}>
                      {models.models.map((m) => (
                        <button key={m} className={m === editing.model ? 'primary' : ''}
                          onClick={() => setEditing({ ...editing, model: m })}>
                          {m}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {test && (
              <div className={`card ${test.ok ? '' : 'bad'}`} style={{ background: test.ok ? 'var(--bg)' : undefined }}>
                <b>{test.ok ? '✓ 连接正常' : '✗ 没通'}</b>
                <div className="faint" style={{ marginTop: 4 }}>{test.detail}</div>
              </div>
            )}

            <div className="row" style={{ marginTop: 12 }}>
              <button className="primary" disabled={busy !== '' || !editing.id.trim() || !editing.baseUrl.trim()}
                onClick={() => void save()}>
                {busy === 'save' ? '保存中…' : '保存'}
              </button>
              <button
                disabled={busy !== '' || dirty}
                title={dirty ? '先保存，测试要拿钥匙串里的 key' : ''}
                onClick={() => {
                  setBusy('test');
                  setTest(null);
                  void window.assit.providerTest(editing)
                    .then(setTest)
                    .catch((e: Error) => setError(e.message))
                    .finally(() => setBusy(''));
                }}
              >
                {busy === 'test' ? '测试中…' : '测试连接'}
              </button>
              {dirty && <span className="faint">key 改了，先保存再测</span>}
              <div className="spacer" />
              {s?.providers.some((p) => p.id === editing.id) && (
                <button
                  onClick={() => {
                    void window.assit.providerRemove(editing.id).then(() => { setEditing(null); load(); });
                  }}
                >
                  删除
                </button>
              )}
            </div>
            <p className="faint" style={{ marginBottom: 0 }}>
              「测试连接」会<b>真发一次生成请求</b>，不是只探一下模型列表。
              有些中转的模型列表是写死的，key 错了照样返回 200。
            </p>
          </div>
        </div>
      )}

      {s && s.builtins.some((b) => b.available) && (
        <Fold id="set-builtin" title="环境里现成的" hint="不用配，排在你自己配的后面">
          {s.builtins.filter((b) => b.available).map((b) => (
            <div key={b.id} className="comp">
              <span className="name"><code>{b.id}</code></span>
              <span className="val muted">{b.model}</span>
              <span className="faint">
                {b.kind === 'local' ? '本机，可处理 nda' : '云端，只给 public'}
              </span>
            </div>
          ))}
        </Fold>
      )}

      <Fold
        id="set-mail"
        title="邮箱"
        hint="只读扫一遍收件箱，把约面信、拒信变成待确认事件">
        <MailBox />
      </Fold>

      <Fold id="set-data" title="数据" hint="都在你这台机器上：没有账号、没有同步、没有服务端">
        <p className="faint" style={{ marginTop: 0 }}>
          所有数据都在<b>你这台机器上</b>：岗位、档案、投递快照、面试录音、题库。
          没有账号，没有同步，没有服务端。面试录音的转写<b>只走本机模型</b>，
          连「可选开启云端」的开关都不提供：录音里有对方的声音。
        </p>
        {s && (
          <p>
            <button onClick={() => void window.assit.reveal(s.dbPath)}>在访达中显示</button>
          </p>
        )}
        <Backup />
      </Fold>

      {props.ctx?.rubricError && (
        <div className="card bad">
          <b>打分规则读不了</b>
          <div className="faint">{props.ctx.rubricError.slice(0, 300)}</div>
        </div>
      )}
    </>
  );
}

type PickedBackup = NonNullable<Awaited<ReturnType<typeof window.assit.backupPick>>>;
type MadeBackup = NonNullable<Awaited<ReturnType<typeof window.assit.backupCreate>>>;

/**
 * 备份与恢复（plan S0.1）。
 *
 * 在这之前这一屏只有一句「要备份就整个文件夹拷走」，而那句话是错的：
 * SQLite 开着 WAL，拷 `assit.sqlite` 会漏掉还在 `-wal` 里的改动 ——
 * 拷出来的东西看着像一份备份，直到你真的需要它。
 *
 * 恢复要重启应用，所以它必须先说清会发生什么，再给按钮。
 */
function Backup(): JSX.Element {
  const [busy, setBusy] = useState<string | null>(null);
  const [made, setMade] = useState<MadeBackup | null>(null);
  const [picked, setPicked] = useState<PickedBackup | null>(null);
  const [withAudio, setWithAudio] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const run = async (what: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(what);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ marginTop: 14 }}>
      <h3 className="glabel" style={{ margin: '0 0 6px' }}>备份</h3>
      <div className="row">
        <button
          className="primary"
          disabled={!!busy}
          onClick={() => void run('backup', async () => {
            const r = await window.assit.backupCreate({ withAudio });
            setMade(r);
            setPicked(null);
          })}
        >
          {busy === 'backup' ? '备份中…' : '备份到…'}
        </button>
        <button
          disabled={!!busy}
          onClick={() => void run('pick', async () => {
            const r = await window.assit.backupPick();
            setPicked(r);
            setMade(null);
          })}
        >
          从备份恢复…
        </button>
        <label className="muted" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <input type="checkbox" checked={withAudio} onChange={(e) => setWithAudio(e.target.checked)} />
          连录音一起备份
        </label>
      </div>
      <p className="faint">
        备份里有档案、主张、投递快照、题库和存档的简历字节。
        {withAudio
          ? ' 录音也会进去 —— 它本来 30 天自动删，放进备份就一直在了。'
          : ' 录音不进去：它 30 天自动删，放进备份等于废掉那条策略。'}
        <br />
        API key 和 GitHub token <b>不在备份里</b>，它们在系统钥匙串。恢复之后要重新填一次。
      </p>

      {err && <p className="err">{err}</p>}

      {made && (
        <div className="card good">
          <b>备份好了</b>
          <div className="faint mono">{made.dest}</div>
          <div className="faint">
            {made.fileCount} 个文件 · {(made.bytes / 1024 / 1024).toFixed(1)} MB ·
            主张 {made.counts.claims}、投递 {made.counts.applications}、题目 {made.counts.questions}、
            面试 {made.counts.sessions}
          </div>
        </div>
      )}

      {picked && !picked.ok && (
        <div className="card bad">
          <b>这份备份核对不过，没恢复</b>
          <div className="faint mono">{picked.dir}</div>
          {picked.missing.length > 0 && <div className="faint">少了：{picked.missing.join('、')}</div>}
          {picked.corrupt.length > 0 && <div className="faint">内容对不上：{picked.corrupt.join('、')}</div>}
        </div>
      )}

      {picked?.ok && (
        <div className="card warn">
          <b>核对通过</b>
          <div className="faint mono">{picked.dir}</div>
          <div className="faint">
            备份于 {picked.createdAt.slice(0, 16).replace('T', ' ')} · {picked.fileCount} 个文件 ·
            主张 {picked.counts.claims}、投递 {picked.counts.applications}、题目 {picked.counts.questions}、
            面试 {picked.counts.sessions}
          </div>
          <p style={{ marginBottom: 6 }}>
            恢复会用这份数据<b>替换当前数据</b>。现在的数据目录会被整个挪到旁边，不会删。
            恢复完应用要重启。
          </p>
          <button
            className="primary"
            disabled={!!busy}
            onClick={() => void run('restore', async () => {
              await window.assit.backupRestore();
            })}
          >
            {busy === 'restore' ? '恢复中…' : '恢复并重启'}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * 邮箱（DESIGN §7.3 / plan S2.1）。
 *
 * 三件事在界面上必须说清楚，否则这一块会让人不敢用：
 *
 *   - **只读。** 不标已读、不移动、不删除。这是你自己也在用的邮箱，
 *     一个把未读标成已读的工具会让你错过真正重要的信。
 *   - **先过白名单再取正文。** 只对招聘平台、你投过的公司、主题像求职的
 *     那几封拉正文。银行流水和家人的信连正文都不会被读。
 *   - **密码只进钥匙串。** 没有钥匙串就拒绝保存，不退化成明文 ——
 *     data/ 会被备份、会同步到云盘、会在你打包日志发给别人时一起出去。
 *
 * 扫出来的事件一律**待确认**：邮件分类一定会误判，而一封「很遗憾」
 * 可能是另一个岗位的。确认在投递页的时间线上做。
 */
function MailBox(): JSX.Element {
  const [st, setSt] = useState<MailStatus | null>(null);
  const [form, setForm] = useState({ user: '', host: '', password: '' });
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [scan, setScan] = useState<MailScanResult | null>(null);
  const [apps, setApps] = useState<PipelineRow[]>([]);

  const load = useCallback(() => {
    window.assit.mailStatus()
      .then((r) => {
        setSt(r);
        if (r.account) setForm((f) => ({ ...f, user: r.account!.user, host: r.account!.host }));
      })
      .catch((e: Error) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  const act = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(label); setErr(null);
    try { await fn(); load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };

  const noKeychain = st?.keychain === 'none';

  return (
    <>
      <p className="faint" style={{ marginTop: 0 }}>
        <b>只读</b>：不标已读、不移动、不删除。先按白名单筛（招聘平台、你投过的公司、
        主题像求职的），只有放行的那几封才会去取正文，取回来还要先脱敏。
        银行、物流、家人的信连正文都不会被读到。
      </p>

      {err && <p className="err">{err}</p>}

      {noKeychain && (
        <div className="card bad">
          <b>这台机器上找不到系统钥匙串。</b>
          <p className="faint" style={{ marginBottom: 0 }}>
            密码不会退化成明文存在 data/ 里 —— 那个目录会被备份、会同步到云盘、
            会在你打包日志发给别人排查时一起出去。Linux 装一下 <code>libsecret-tools</code>。
          </p>
        </div>
      )}

      <div className="row fieldrow" style={{ flexWrap: 'wrap' }}>
        <label className="field" style={{ minWidth: 200, flex: 1 }}>
          <span className="flabel">邮箱地址</span>
          <input
            value={form.user}
            placeholder="you@qq.com"
            onChange={(e) => setForm({ ...form, user: e.target.value })} />
        </label>
        <label className="field" style={{ minWidth: 170 }}>
          <span className="flabel">IMAP 主机</span>
          <input
            value={form.host}
            placeholder="imap.qq.com"
            onChange={(e) => setForm({ ...form, host: e.target.value })} />
        </label>
        <label className="field" style={{ minWidth: 190, flex: 1 }}>
          <span className="flabel">
            应用专用密码
            {st?.hasPassword && <span className="tag good">钥匙串里已有</span>}
          </span>
          <input
            type="password"
            value={form.password}
            placeholder={st?.hasPassword ? '不填就不动已存的那个' : '不是登录密码'}
            onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </label>
        <button
          className="primary"
          disabled={busy !== '' || !form.user || !form.host}
          onClick={() => void act('save', async () => {
            await window.assit.mailSave({
              user: form.user, host: form.host,
              password: form.password || undefined,
            });
            setForm((f) => ({ ...f, password: '' }));
          })}>
          {busy === 'save' ? '保存中…' : '保存'}
        </button>
      </div>
      <p className="faint">
        多数邮箱要用<b>应用专用密码</b>，不是登录密码（QQ / 163 在设置里叫「授权码」）。
        密码只进系统钥匙串，不进数据库、不进配置文件、不进环境变量。
      </p>

      {st?.account && (
        <>
          <div className="comp">
            <span className="name">上次扫描</span>
            <span className="val" />
            <span className="muted">
              {st.account.lastScanAt
                ? `${st.account.lastScanAt.slice(0, 16).replace('T', ' ')} · 看了 ${st.account.lastSeen} 封，写入 ${st.account.lastWritten} 条`
                : '还没扫过'}
              {st.account.lastError && (
                <div className="err">上次失败：{st.account.lastError}</div>
              )}
            </span>
          </div>
          <div className="row">
            <button
              className="primary"
              disabled={busy !== '' || !st.hasPassword}
              onClick={() => void act('scan', async () => {
                setScan(null);
                const r = await window.assit.mailScan(7);
                setScan(r);
                if (r.unmatched.length > 0) {
                  setApps(await window.assit.applyPipeline());
                }
              })}>
              {busy === 'scan' ? '扫描中…' : '扫一遍'}
            </button>
            {busy === 'scan' && (
              <button onClick={() => void window.assit.tasksCancel('扫邮箱')}>取消</button>
            )}
            <button
              disabled={busy !== ''}
              onClick={() => {
                if (!window.confirm('忘掉这个邮箱？钥匙串里的密码也会一起删掉。')) return;
                void act('forget', () => window.assit.mailForget());
              }}>
              忘掉这个邮箱
            </button>
            {!st.hasPassword && <span className="faint">钥匙串里还没有密码，先保存一次</span>}
          </div>
        </>
      )}

      {scan && (
        <div className="card">
          <h2>这一遍的结果</h2>
          <p>
            看了 <b>{scan.seen}</b> 封，白名单放行 <b>{scan.kept}</b> 封，
            写进 <b>{scan.written}</b> 条<b>待确认</b>事件
            {scan.ambiguous > 0 && <>（其中 {scan.ambiguous} 条挂载有歧义）</>}。
          </p>
          <p className="faint">
            写进去的都是待确认，<b>不改投递状态、不进漏斗</b>。
            去投递页点开对应那条，在时间线上确认或驳回。
            {Object.keys(scan.skippedReasons).length > 0 && (
              <>
                <br />
                被白名单挡掉的：
                {Object.entries(scan.skippedReasons).map(([k, v]) => `${k} ${v} 封`).join('、')}
                （只留了计数，内容没被读）。
              </>
            )}
          </p>

          {scan.unmatched.length > 0 && (
            <>
              <h2 style={{ marginTop: 14 }}>这几封判得出是什么事，但不知道属于哪条投递</h2>
              <p className="faint" style={{ marginTop: 0 }}>
                常见两种：HR 用个人邮箱发的，或者岗位是你粘贴入库的、没有公司链接。
                机器判不了就交给你，<b>不猜一条挂上去</b>。
                现在不处理也丢不了 —— 它们没被写入，下次扫描还会再出现。
              </p>
              {scan.unmatched.map((p) => (
                <div key={p.messageId} className="reccard">
                  <div className="row" style={{ alignItems: 'baseline' }}>
                    <span className="tag warn">{p.eventType}</span>
                    <b style={{ flex: 1 }}>{p.subject}</b>
                    <span className="faint">{p.from}</span>
                  </div>
                  <div className="row" style={{ marginTop: 6 }}>
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        const id = e.target.value;
                        if (!id) return;
                        void act('attach', () => window.assit.mailAttach(p, id));
                      }}>
                      <option value="">挂到哪条投递上…</option>
                      {apps.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.company} · {a.title}（{a.sentAt.slice(0, 10)} 投）
                        </option>
                      ))}
                    </select>
                    <span className="faint">挂上去之后仍然是待确认</span>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </>
  );
}
