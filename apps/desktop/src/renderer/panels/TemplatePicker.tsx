import { useCallback, useEffect, useState } from 'react';
import type { LatexProbe, ResumeTemplate } from '../../preload/index.js';

/**
 * 简历模板选择。
 *
 * 每套模板配的是「适合谁」那一句，不是「现代简约大气」。
 * 选模板的人真正要判断的是「投这家公司用哪套不失分」，
 * 而形容词回答不了这个问题。
 *
 * LaTeX 那五套需要本机有 tectonic / xelatex。**没装不是错误，是一种状态** ——
 * 所以这里把该装什么写出来，并且照样让人选：生成时会退回 HTML 排版，
 * 内容一模一样，只是排版没那么讲究，而结果里会说清为什么退回。
 */

export function TemplatePicker(props: {
  value: string;
  onChange: (id: string) => void;
}): JSX.Element {
  const [list, setList] = useState<ResumeTemplate[] | null>(null);
  const [tex, setTex] = useState<LatexProbe | null>(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const load = useCallback(() => {
    void window.assit.templatesList().then(setList).catch((e: Error) => setErr(e.message));
    void window.assit.templatesLatexProbe().then(setTex).catch(() => setTex(null));
  }, []);
  useEffect(load, [load]);

  const current = list?.find((t) => t.id === props.value) ?? null;
  const texMissing = tex !== null && tex.engine === null;

  const doImport = async (engine: 'html' | 'latex'): Promise<void> => {
    setImporting(true);
    setErr(null);
    try {
      // 选文件、读、导入都在主进程里做完 —— 渲染层不经手路径
      const t = await window.assit.templatesImportFile(engine);
      if (!t) return;
      load();
      props.onChange(t.id);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div style={{ margin: '6px 0 10px' }}>
      <div className="row">
        <span className="faint">模板</span>
        <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
          <optgroup label="HTML · 不需要额外安装">
            {(list ?? []).filter((t) => t.engine === 'html').map((t) => (
              <option key={t.id} value={t.id}>{t.name}{t.custom ? '（自己导入）' : ''}</option>
            ))}
          </optgroup>
          <optgroup label={texMissing ? 'LaTeX · 本机没有引擎，会退回 HTML 排版' : 'LaTeX · 排版更讲究'}>
            {(list ?? []).filter((t) => t.engine === 'latex').map((t) => (
              <option key={t.id} value={t.id}>{t.name}{t.custom ? '（自己导入）' : ''}</option>
            ))}
          </optgroup>
        </select>
        <button onClick={() => setOpen(!open)}>{open ? '收起' : '全部模板…'}</button>
      </div>

      {current && <p className="faint" style={{ margin: '4px 0 0' }}>{current.note}</p>}

      {current?.engine === 'latex' && texMissing && (
        <p className="faint" style={{ margin: '4px 0 0' }}>
          <span className="tag warn">会退回 HTML</span>{' '}
          {tex!.reason} 想用 LaTeX 排版的话：<code>{tex!.install[0]}</code>
        </p>
      )}

      {open && (
        <div className="card" style={{ background: 'var(--surface-2)', marginTop: 8 }}>
          <table>
            <tbody>
              {(list ?? []).map((t) => (
                <tr
                  key={t.id}
                  onClick={() => props.onChange(t.id)}
                  style={{ cursor: 'pointer', background: t.id === props.value ? 'var(--accent-soft)' : undefined }}
                >
                  <td>
                    <b>{t.name}</b>
                    <span className="tag" style={{ marginLeft: 6 }}>{t.engine === 'latex' ? 'LaTeX' : 'HTML'}</span>
                    {t.custom && <span className="tag good" style={{ marginLeft: 4 }}>自己导入</span>}
                    <div className="faint">{t.note}</div>
                    {/* 参考了谁、什么许可 —— 这是我们能光明正大用它的依据 */}
                    {t.credit && (
                      <div className="faint" style={{ fontSize: 11 }}>
                        版式参考{' '}
                        <a href="#" onClick={(e) => { e.preventDefault(); void window.assit.openExternal(t.credit!.url); }}>
                          {t.credit.source}
                        </a>{' '}
                        · {t.credit.license}
                      </div>
                    )}
                  </td>
                  <td className="num">
                    {t.custom && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void window.assit.templatesRemove(t.id).then(() => {
                            if (props.value === t.id) props.onChange('classic');
                            load();
                          });
                        }}
                      >移除</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="row" style={{ marginTop: 8 }}>
            <button disabled={importing} onClick={() => void doImport('html')}>导入一段 CSS…</button>
            <button disabled={importing} onClick={() => void doImport('latex')}>导入一个 .tex…</button>
          </div>
          <p className="faint" style={{ margin: '6px 0 0' }}>
            {/* 这条要说清楚，否则人会拿一整个 HTML 文件来导入然后困惑 */}
            HTML 模板导入的是<b> CSS </b>，不是整个 HTML：骨架（哪些内容、什么顺序、
            待补占位符怎么标）由程序生成，你换的是外观。类名在
            <code> r-name / r-section-title / r-entry / r-bullet / r-todo</code> 这一套。
          </p>
          <p className="faint" style={{ margin: '2px 0 0' }}>
            .tex 模板要有 <code>{'{{body}}'}</code>，还能用{' '}
            <code>{'{{name}} {{role}} {{contacts}} {{summary}}'}</code>。
          </p>
          {err && <p className="err">{err}</p>}
        </div>
      )}
    </div>
  );
}
