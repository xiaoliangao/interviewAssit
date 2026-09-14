import { useCallback, useEffect, useState } from 'react';
import { Fold } from '../Fold.js';
import type { AppContext, ConnectionTest, ProviderView, SettingsView } from '../../preload/index.js';

/**
 * 设置 —— 就一件事：把模型 API 配起来。
 *
 * 上一版这里还铺着任务路由表、隐私约束清单、版本号。全都只能看不能改，
 * 结果是**唯一需要你动手的那件事（填 key）淹在一堆解释文字中间**。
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
      <p className="sub">配模型 API。改简历、拆 JD、出追问都要用它 —— 不配也能用，只是那几处会停在「没有可用模型」。</p>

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
                      {p.kind === 'local' ? '本机 · 可处理 nda' : '云端 · 只能 public'}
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
                placeholder={editing.hasKey ? `已配（${editing.keyHint}）—— 留空就不动它` : '粘贴 key'}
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
                title={dirty ? '先保存 —— 测试要拿钥匙串里的 key' : ''}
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
              「测试连接」会<b>真发一次生成请求</b>，不是只探一下模型列表 ——
              有些中转的模型列表是写死的，key 错了照样返回 200。
            </p>
          </div>
        </div>
      )}

      {s && s.builtins.some((b) => b.available) && (
        <Fold id="set-builtin" title="另外还探到这些" hint="环境里本来就有的接入点，不用配">
          <p className="faint" style={{ marginTop: 0 }}>
            环境里本来就有的，不用配。它们排在你配的接入点后面。
          </p>
          {s.builtins.filter((b) => b.available).map((b) => (
            <div key={b.id} className="comp">
              <span className="name"><code>{b.id}</code></span>
              <span className="val muted">{b.model}</span>
              <span className="faint">
                {b.kind === 'local' ? '本机，可处理 nda' : b.kind === 'cli' ? '本机命令行，但会联网 —— 只给 public' : '云端，只给 public'}
              </span>
            </div>
          ))}
        </Fold>
      )}

      <Fold id="set-data" title="数据" hint="都在你这台机器上：没有账号、没有同步、没有服务端">
        <p className="faint" style={{ marginTop: 0 }}>
          所有数据都在<b>你这台机器上</b>：岗位、档案、投递快照、面试录音、题库。
          没有账号，没有同步，没有服务端。面试录音的转写<b>只走本机模型</b>，
          连「可选开启云端」的开关都不提供 —— 录音里有对方的声音。
        </p>
        {s && (
          <p style={{ marginBottom: 0 }}>
            <button onClick={() => void window.assit.reveal(s.dbPath)}>在访达中显示</button>
            <span className="faint" style={{ marginLeft: 8 }}>
              要备份就整个文件夹拷走 —— 这是这个工具里唯一不可重建的东西。
            </span>
          </p>
        )}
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
