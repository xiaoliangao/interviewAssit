import { useCallback, useEffect, useState } from 'react';
import type { FactsView, FieldRequest, ProfileDraft, RubricDraft } from '../../preload/index.js';
import { Claims } from './Claims.js';
import { Fold, openFold } from '../Fold.js';
import { Repos } from './Repos.js';

/**
 * 事实库 & 简历 —— 照网申简历的样子排（DESIGN §5.2）。
 *
 * 为什么长得像网申表单而不是「配置页」：这份档案的唯一用途就是
 * 被照抄进网申表单和简历。长得一样，你填的时候就知道它会出现在哪。
 *
 * 两条边界体现在界面上：
 *   - 登记字段（上半屏）永不经过改写模型，所以是朴素输入框，必填标 *
 *   - 主张（下半屏）是叙事资产，这里只读 —— 责任等级由面试结果改，
 *     不由你在表单里随手调（反向边在 §8.2）
 */

interface FieldSpec {
  key: string;
  label: string;
  required?: boolean;
  placeholder?: string;
  hint?: string;
  type?: 'text' | 'select' | 'yearmonth' | 'region' | 'city';
  options?: string[];
  /** 占几列（共 12）。按内容的实际宽度给，别让手机号占满一行 */
  span?: 2 | 3 | 4 | 5 | 6 | 8 | 12;
  /** 这一栏的内容大概多长（字符宽）。不写就撑满格子 —— 链接类就该这样 */
}

/**
 * 网申表单最常问的那一批。顺序照着真实表单排，而 `span` 让每一行正好凑满 12。
 *
 * ## 为什么每行必须凑满
 *
 * 原来是 3+5+2、4+6、4+4+4、4 —— 有两行右边空着两格，籍贯那行右边空着
 * 八格。加上输入框各自按内容取宽（姓名限死 10 字符、下拉按文字撑），
 * 一屏上出现了六种不同的右边缘：姓名到 320、手机到 480、英文名到 740、
 * 性别到 840、邮箱到 870、GitHub 到 1000。
 *
 * 那个「按内容取宽」的想法本身没错，错在它和网格同时存在：
 * 网格的全部价值是让视线有一条能往下扫的竖线，而每个控件各自缩宽之后，
 * 对齐的只剩左边缘。**付了网格的成本，没拿到网格的好处。**
 *
 * 现在改成：格子决定宽度，控件填满格子；内容短的字段给它小的 span。
 * 「男」那个下拉不会占 320 像素，因为它的格子本来就只有两列宽。
 */
const BASIC: FieldSpec[] = [
  // 身份：姓名 英文名 性别 出生年月
  { key: 'name.zh', label: '姓名', required: true, placeholder: '身份证上的名字', span: 3 },
  { key: 'name.en', label: '英文名 / 拼音', placeholder: 'San Zhang', span: 3 },
  { key: 'gender', label: '性别', type: 'select', options: ['', '男', '女'], span: 2 },
  { key: 'birth', label: '出生年月', type: 'yearmonth', span: 4 },
  // 联系方式：手机 邮箱 政治面貌
  { key: 'phone', label: '手机', required: true, placeholder: '13800000000', span: 4 },
  { key: 'email', label: '邮箱', required: true, placeholder: 'you@example.com', span: 5 },
  { key: 'political', label: '政治面貌', type: 'select', options: ['', '群众', '共青团员', '中共党员', '民主党派', '其他'], span: 3 },
  // 地域：两个省市联动并排，宽度一样 —— 它们是同一类东西
  { key: 'city', label: '现居城市', type: 'city', span: 6 },
  { key: 'hometown', label: '籍贯', type: 'region', span: 6 },
  // 链接：并排。各占半行比各占一整行好看，也省掉两行高度
  { key: 'github', label: 'GitHub', placeholder: 'https://github.com/…', span: 6 },
  { key: 'website', label: '个人主页 / 博客', placeholder: 'https://…', span: 6 },
];

const DEGREES = ['大专', '本科', '硕士', '博士', '其他'];

const SPLIT = /[、,，\s]+/;

function Star(): JSX.Element {
  return <span className="req">*</span>;
}

function Pending(): JSX.Element {
  return <span className="pending">待填写</span>;
}

function Chips(props: { value: string[]; onChange: (v: string[]) => void; placeholder: string }): JSX.Element {
  return (
    <input
      className="full"
      placeholder={props.placeholder}
      defaultValue={props.value.join('、')}
      onBlur={(e) => props.onChange(e.target.value.split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean))}
    />
  );
}

/**
 * 技术栈：勾，不是打字。
 *
 * 手打的后果是沉默的错配 —— 你写「Golang」，JD 解析把它归一成 `go`，
 * 两边对不上，屏幕上你明明填了，分数里却算没命中，而且不报错。
 * 清单和 JD 解析用的是同一份词表，勾出来的一定能对上。
 *
 * 清单之外的词仍然能加：加进来的词会进入 JD 解析的词表，
 * 所以内部框架、小众库同样能被匹配到 —— 清单是省事，不是围栏。
 */
function StackPicker(props: {
  value: string[];
  catalog: { label: string; items: string[] }[];
  onChange: (v: string[]) => void;
}): JSX.Element {
  const [custom, setCustom] = useState('');
  const on = new Set(props.value.map((x) => x.toLowerCase()));
  const known = new Set(props.catalog.flatMap((g) => g.items));
  const extras = props.value.filter((x) => !known.has(x.toLowerCase()));

  const toggle = (t: string): void => {
    props.onChange(on.has(t) ? props.value.filter((x) => x.toLowerCase() !== t) : [...props.value, t]);
  };
  const addCustom = (): void => {
    const add = custom.split(SPLIT).map((x) => x.trim()).filter(Boolean).filter((x) => !on.has(x.toLowerCase()));
    if (add.length) props.onChange([...props.value, ...add]);
    setCustom('');
  };

  return (
    <div>
      {props.catalog.map((g) => (
        <div key={g.label} className="pickgroup">
          <div className="glabel">{g.label}</div>
          <div className="picks">
            {g.items.map((t) => (
              <button
                key={t}
                type="button"
                className={on.has(t) ? 'pick on' : 'pick'}
                onClick={() => toggle(t)}
              >{t}</button>
            ))}
          </div>
        </div>
      ))}
      <div className="pickgroup">
        <div className="glabel">自己加的（清单里没有的内部框架、小众库都能加）</div>
        <div className="picks">
          {extras.map((t) => (
            <button key={t} type="button" className="pick custom on" onClick={() => toggle(t.toLowerCase())}>
              {t} ×
            </button>
          ))}
          <input
            style={{ width: 160 }}
            placeholder="加一个，回车"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } }}
            onBlur={addCustom}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * 出生年月：两个下拉，不是让人打字。
 *
 * 网申表单问的就是年 + 月两个下拉，而这个字段的唯一用途是被照抄进那些表单。
 * 让人手打的代价是每份表单前都要想一次格式（1996-03？1996/3？96年3月）。
 */
function YearMonth(props: { value: string; onChange: (v: string) => void }): JSX.Element {
  const now = new Date().getFullYear();
  const [y, m] = (props.value || '').split('-');
  const set = (yy: string, mm: string): void => props.onChange(yy && mm ? `${yy}-${mm}` : yy || '');
  return (
    <div className="row" style={{ gap: 6 }}>
      <select value={y ?? ''} onChange={(e) => set(e.target.value, m ?? '01')}>
        <option value="">年</option>
        {Array.from({ length: 50 }, (_, i) => String(now - 14 - i)).map((yy) => (
          <option key={yy} value={yy}>{yy}</option>
        ))}
      </select>
      <select value={m ?? ''} disabled={!y} onChange={(e) => set(y ?? '', e.target.value)}>
        <option value="">月</option>
        {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((mm) => (
          <option key={mm} value={mm}>{Number(mm)}</option>
        ))}
      </select>
    </div>
  );
}

/**
 * 省 / 市两级下拉。
 *
 * `whole=false` 时只存市名（「现居城市」那一栏表单只问城市），
 * `whole=true` 存「省+市」（籍贯）。留一个「其他」口子直接手填 ——
 * 行政区划会调整，一个填不进去的下拉比自由输入糟得多。
 */
function RegionPick(props: {
  value: string;
  whole: boolean;
  provinces: { name: string; cities: string[] }[];
  onChange: (v: string) => void;
}): JSX.Element {
  const provinces = props.provinces ?? [];
  const guess = (): { p: string; c: string } => {
    const v = (props.value || '').replace(/[省市]$/g, '');
    if (!v) return { p: '', c: '' };
    for (const p of provinces) {
      if (v === p.name) return { p: p.name, c: '' };
      if (v.startsWith(p.name)) {
        const rest = v.slice(p.name.length);
        const c = p.cities.find((x) => x === rest);
        if (c) return { p: p.name, c };
      }
      const direct = p.cities.find((x) => x === v);
      if (direct) return { p: p.name, c: direct };
    }
    return { p: '', c: '' };
  };
  const { p, c } = guess();
  const custom = Boolean(props.value) && !p;
  const emit = (pp: string, cc: string): void => {
    if (!pp) return props.onChange('');
    if (!props.whole) return props.onChange(cc || pp);
    props.onChange(!cc || cc === pp ? pp : `${pp}${cc}`);
  };

  if (custom) {
    return (
      <div className="row" style={{ gap: 6 }}>
        <input className="full" value={props.value} onChange={(e) => props.onChange(e.target.value)} />
        <button onClick={() => props.onChange('')}>用下拉选</button>
      </div>
    );
  }
  return (
    <div className="row" style={{ gap: 6 }}>
      <select value={p} onChange={(e) => emit(e.target.value, '')}>
        <option value="">省 / 直辖市</option>
        {provinces.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
        <option value="__other">其他（手填）</option>
      </select>
      <select value={c} disabled={!p} onChange={(e) => emit(p, e.target.value)}>
        <option value="">市</option>
        {(provinces.find((x) => x.name === p)?.cities ?? []).map((x) => (
          <option key={x} value={x}>{x}</option>
        ))}
      </select>
    </div>
  );
}

/** 期望城市：多选，从同一份省市表里挑，避免「杭州」「杭州市」两种写法。 */
function CityChips(props: {
  value: string[];
  provinces: { name: string; cities: string[] }[];
  onChange: (v: string[]) => void;
}): JSX.Element {
  const [prov, setProv] = useState('');
  const add = (city: string): void => {
    if (city && !props.value.includes(city)) props.onChange([...props.value, city]);
  };
  return (
    <div>
      <div className="picks" style={{ marginBottom: 6 }}>
        {props.value.map((c) => (
          <button key={c} className="pick on" onClick={() => props.onChange(props.value.filter((x) => x !== c))}>
            {c} ×
          </button>
        ))}
        {props.value.length === 0 && <span className="faint">留空 = 不限</span>}
      </div>
      <div className="row" style={{ gap: 6 }}>
        <select value={prov} onChange={(e) => setProv(e.target.value)}>
          <option value="">省 / 直辖市</option>
          {(props.provinces ?? []).map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
        </select>
        <select value="" disabled={!prov} onChange={(e) => { add(e.target.value); }}>
          <option value="">加一个城市</option>
          {(props.provinces.find((p) => p.name === prov)?.cities ?? []).map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** 一行「标签 : 输入框」。必填没填就在标签后面挂一个「待填写」。 */
/**
 * 校验结果里的 `where` 指向哪一块。
 *
 * `where` 形如 `fields.phone`、`records.certificate.0.issued_at`、
 * `profile.cities`。认不出来就返回 null，宁可不跳也不要跳错地方。
 */
function foldOf(where: string | undefined): { fold: string; key: string | null } | null {
  if (!where) return null;
  const field = /^fields\.(.+)$/.exec(where);
  if (field) return { fold: 'facts-basic', key: field[1]! };
  const rec = /^records\.([a-z]+)/.exec(where);
  if (rec) {
    const fold = {
      education: 'facts-edu',
      employment: 'facts-work',
      certificate: 'facts-cert',
      language: 'facts-cert',
    }[rec[1]!];
    return fold ? { fold, key: null } : null;
  }
  if (where.startsWith('profile.')) return { fold: 'facts-intent', key: null };
  return null;
}

function Field(props: {
  spec: FieldSpec;
  value: string;
  provinces: { name: string; cities: string[] }[];
  onChange: (v: string) => void;
  highlight?: boolean;
}): JSX.Element {
  const { spec } = props;
  const empty = !props.value.trim();
  const control =
    spec.type === 'select' ? (
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        {(spec.options ?? []).map((o) => (
          <option key={o} value={o}>{o || '未填'}</option>
        ))}
      </select>
    ) : spec.type === 'yearmonth' ? (
      <YearMonth value={props.value} onChange={props.onChange} />
    ) : spec.type === 'region' || spec.type === 'city' ? (
      <RegionPick
        value={props.value}
        whole={spec.type === 'region'}
        provinces={props.provinces}
        onChange={props.onChange}
      />
    ) : (
      <input
        id={`f-${spec.key}`}
        value={props.value}
        placeholder={spec.placeholder ?? ''}
        onChange={(e) => props.onChange(e.target.value)}
      />
    );

  return (
    <div className={`field s${spec.span ?? 12}${props.highlight ? ' jump' : ''}`} data-field={spec.key}>
      <label htmlFor={`f-${spec.key}`}>
        {spec.label}
        {spec.required && <Star />}
        {spec.required && empty && <Pending />}
      </label>
      {control}
      {spec.hint && <div className="faint">{spec.hint}</div>}
    </div>
  );
}

export function Facts(props: { onChanged: () => void; jumpToMissing?: number }): JSX.Element {
  const [v, setV] = useState<FactsView | null>(null);
  const [profile, setProfile] = useState<ProfileDraft | null>(null);
  const [rubric, setRubric] = useState<RubricDraft>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  /** 跳转高亮的目标。null = 没有 */
  const [jump, setJump] = useState<{ fold: string; key: string | null } | null>(null);

  const load = useCallback(() => {
    window.assit.factsRead()
      .then((r) => { setV(r); setProfile(r.profile); setRubric(r.rubric); setDirty(false); })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  // 从侧栏那个「N 项必填还没写」跳过来：展开对应的块，滚到第一项并聚焦。
  //
  // 目标从 findings 里取，也就是侧栏那个数字的同一个来源。
  // 第一版是另写一套「哪些算必填」的判断，结果两边对不上：侧栏说缺 1 项，
  // 跳转算出来"什么都不缺"，于是点了没反应。同一个问题有两套答案时，
  // 迟早会有一套是错的。
  useEffect(() => {
    if (!props.jumpToMissing || !v) return;
    const first = v.findings.find((f) => f.severity === 'error');
    const target = foldOf(first?.where);
    if (!target) return;
    openFold(target.fold);
    setJump(target);

    // 等折叠展开、DOM 上完再滚：收起时元素是 hidden 的，量不出位置
    const t = setTimeout(() => {
      const el = target.key
        ? document.querySelector<HTMLElement>(`[data-field="${target.key}"]`)
        : document.getElementById(target.fold);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // 缺的是整段经历时里面还没有输入框，「+ 添加」才是下一步
      el?.querySelector<HTMLElement>('input, select, .fold-body button')?.focus();
    }, 120);
    // 高亮两秒后褪掉。不会消失的高亮会被当成错误状态。
    const off = setTimeout(() => setJump(null), 2200);
    return () => { clearTimeout(t); clearTimeout(off); };
  }, [props.jumpToMissing, v]);

  const setField = (k: string, val: string): void => {
    setProfile((p) => (p ? { ...p, fields: { ...p.fields, [k]: val } } : p));
    setDirty(true);
  };
  const setRec = (kind: keyof ProfileDraft['records'], i: number, k: string, val: unknown): void => {
    setProfile((p) => {
      if (!p) return p;
      const arr = [...p.records[kind]];
      arr[i] = { ...arr[i], [k]: val };
      return { ...p, records: { ...p.records, [kind]: arr } };
    });
    setDirty(true);
  };
  const addRec = (kind: keyof ProfileDraft['records'], tpl: Record<string, unknown>): void => {
    setProfile((p) => (p ? { ...p, records: { ...p.records, [kind]: [...p.records[kind], tpl] } } : p));
    setDirty(true);
  };
  const delRec = (kind: keyof ProfileDraft['records'], i: number): void => {
    setProfile((p) => (p ? { ...p, records: { ...p.records, [kind]: p.records[kind].filter((_, j) => j !== i) } } : p));
    setDirty(true);
  };
  const setPref = (k: string, val: unknown): void => {
    setProfile((p) => (p ? { ...p, preferences: { ...p.preferences, [k]: val } } : p));
    setDirty(true);
  };

  const save = async (): Promise<void> => {
    if (!profile) return;
    setError(null);
    try {
      const a = await window.assit.factsSaveProfile(profile);
      const b = v?.rubricFile ? await window.assit.factsSaveRubric(rubric) : { issues: [] };
      const issues = [...a.issues, ...b.issues];
      setMsg(issues.length === 0 ? '已保存到文件' : `已保存，但有 ${issues.length} 处还不合法（见上方清单）`);
      setDirty(false);
      load();
      props.onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const sync = async (): Promise<void> => {
    setError(null);
    try {
      const r = await window.assit.factsSync();
      setMsg(`已同步进库：字段 ${r.profileFields} · 主张新增 ${r.claimsInserted} / 更新 ${r.claimsUpdated}`);
      load();
      props.onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const fieldStatus = async (k: string, s: 'pending' | 'filled' | 'ignored'): Promise<void> => {
    await window.assit.factsFieldStatus(k, s);
    load();
  };

  if (!profile || !v) {
    return (
      <>
        <div className="page-head"><h1>事实库与简历</h1></div>
        {error ? <p className="err">{error}</p> : <p className="spin">读取中…</p>}
      </>
    );
  }

  const missingRequired = BASIC.filter((f) => f.required && !(profile.fields[f.key] ?? '').trim());
  const pendingFields = v.fieldRequests.filter((f) => f.status === 'pending');
  const ignoredFields = v.fieldRequests.filter((f) => f.status === 'ignored');
  const filledCount =
    BASIC.filter((f) => (profile.fields[f.key] ?? '').trim()).length +
    profile.records.education.length + profile.records.employment.length;
  const totalish = BASIC.length + 2;

  return (
    <>
      <div className="page-head">
        <h1>事实库与简历</h1>
        <span className="muted">完整度 {Math.min(100, Math.round((filledCount / totalish) * 100))}%</span>
        {dirty && <span className="tag warn">未保存</span>}
        <div className="spacer" />
        <button className="primary" onClick={() => void save()}>保存</button>
        <button onClick={() => void sync()} title="文件 → SQLite">同步进库</button>
      </div>
      <p className="sub">
        这里的每个值都会被<b>原样照抄</b>进简历和网申表单，不经过模型改写。
        带 <span className="req">*</span> 的是投递前必须有的。
      </p>

      {error && <p className="err">{error}</p>}
      {msg && <div className="card" style={{ marginBottom: 12 }}>{msg}</div>}

      {missingRequired.length > 0 && (
        <div className="card bad">
          <b>还有 {missingRequired.length} 项必填没写：</b>
          {missingRequired.map((f) => <span key={f.key} className="tag bad" style={{ marginLeft: 6 }}>{f.label}</span>)}
          <div className="faint" style={{ marginTop: 6 }}>
            没填完也能存。简历生成和自动填表会停在缺的那一项上。
          </div>
        </div>
      )}

      {/* 网申发现的缺口。这一块是 §7.2 那条反馈边的出口 */}
      {(pendingFields.length > 0 || ignoredFields.length > 0) && (
        <div className="card warn">
          <h2>网申时发现缺的信息</h2>
          <p className="faint" style={{ marginTop: 0 }}>
            自动填表时遇到、档案里却没有的字段。填一次，下次就有值了。
          </p>
          <table>
            <tbody>
              {pendingFields.map((f: FieldRequest) => (
                <tr key={f.key} style={{ cursor: 'default' }}>
                  <td className="flabel">
                    {f.label}
                    <div className="faint">
                      被问过 {f.seenCount} 次{f.lastDomain ? ` · 最近 ${f.lastDomain}` : ''}
                    </div>
                  </td>
                  <td>
                    <div className="row" style={{ gap: 8 }}>
                      <input
                        className="full"
                        placeholder={f.example ?? ''}
                        value={profile.fields[f.key] ?? ''}
                        onChange={(e) => setField(f.key, e.target.value)}
                      />
                      {!(profile.fields[f.key] ?? '').trim() && <Pending />}
                      <button onClick={() => void fieldStatus(f.key, 'ignored')} title="这个我不打算填">
                        不填
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {ignoredFields.map((f) => (
                <tr key={f.key} style={{ cursor: 'default' }}>
                  <td className="flabel faint">{f.label}</td>
                  <td>
                    <span className="faint">已标为不填</span>
                    <button style={{ marginLeft: 8 }} onClick={() => void fieldStatus(f.key, 'pending')}>恢复</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Fold id="facts-basic" title="基本信息" hint="姓名、联系方式、出生年月、籍贯" defaultOpen>
        <div className="fieldgrid">
          {BASIC.map((f) => (
            <Field
              key={f.key}
              spec={f}
              value={profile.fields[f.key] ?? ''}
              provinces={v.provinces ?? []}
              onChange={(val) => setField(f.key, val)}
              highlight={jump?.key === f.key}
            />
          ))}
        </div>
      </Fold>

      <Fold id="facts-edu" highlight={jump?.fold === 'facts-edu'} title="教育经历" hint="学校、学历、专业、起止年月" badge={<Star />}>
        <div className="row">
          <div className="spacer" />
          <button onClick={() => addRec('education', { school: '', degree: '本科', major: '', start_at: '', end_at: null })}>
            + 添加
          </button>
        </div>
        {profile.records.education.length === 0 ? (
          <div className="empty">还没有教育经历 <Pending /></div>
        ) : (
          profile.records.education.map((r, i) => (
            <div key={i} className="reccard">
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <input style={{ minWidth: 180 }} placeholder="学校全称 *" value={String(r.school ?? '')} onChange={(e) => setRec('education', i, 'school', e.target.value)} />
                <select value={String(r.degree ?? '本科')} onChange={(e) => setRec('education', i, 'degree', e.target.value)}>
                  {DEGREES.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
                <input placeholder="专业 *" value={String(r.major ?? '')} onChange={(e) => setRec('education', i, 'major', e.target.value)} />
                <input style={{ width: 96 }} placeholder="入学 2016-09" value={String(r.start_at ?? '')} onChange={(e) => setRec('education', i, 'start_at', e.target.value)} />
                <input style={{ width: 96 }} placeholder="毕业 2020-06" value={String(r.end_at ?? '')} onChange={(e) => setRec('education', i, 'end_at', e.target.value || null)} />
                <label className="muted chk">
                  <input type="checkbox" checked={Boolean(r.is_statutory)} onChange={(e) => setRec('education', i, 'is_statutory', e.target.checked)} />
                  统招
                </label>
                <div className="spacer" />
                <button onClick={() => delRec('education', i)}>删除</button>
              </div>
            </div>
          ))
        )}
        <p className="faint" style={{ marginBottom: 0 }}>「统招」在国内表单里是独立字段，如实填。</p>
      </Fold>

      <Fold id="facts-work" highlight={jump?.fold === 'facts-work'} title="工作与实习" hint="正式工作和实习分开填" badge={<Star />}>
        <div className="row">
          <div className="spacer" />
          <button onClick={() => addRec('employment', { company: '', title: '', kind: '实习', start_at: '', end_at: null, is_current: false })}>
            + 实习
          </button>
          <button onClick={() => addRec('employment', { company: '', title: '', kind: '工作', start_at: '', end_at: null, is_current: false })}>
            + 工作
          </button>
        </div>
        {profile.records.employment.length === 0 ? (
          <div className="empty">还没有工作或实习经历 <Pending /></div>
        ) : (
          profile.records.employment.map((r, i) => (
            <div key={i} className="reccard">
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {/* 网申表单把「工作经历」和「实习经历」分成两张表问。
                    混成一栏的后果很实际：一段三个月的实习被当成正式履历填进去，
                    是背调会查出来的事。 */}
                <select value={String(r.kind ?? '工作')} onChange={(e) => setRec('employment', i, 'kind', e.target.value)}>
                  <option value="工作">工作</option>
                  <option value="实习">实习</option>
                </select>
                <input style={{ minWidth: 210 }} placeholder="公司全称 *（不是简称）" value={String(r.company ?? '')} onChange={(e) => setRec('employment', i, 'company', e.target.value)} />
                <input placeholder="部门" value={String(r.department ?? '')} onChange={(e) => setRec('employment', i, 'department', e.target.value)} />
                <input placeholder="职位 *" value={String(r.title ?? '')} onChange={(e) => setRec('employment', i, 'title', e.target.value)} />
                <input style={{ width: 80 }} placeholder="城市" value={String(r.city ?? '')} onChange={(e) => setRec('employment', i, 'city', e.target.value)} />
                <input style={{ width: 96 }} placeholder="2021-03" value={String(r.start_at ?? '')} onChange={(e) => setRec('employment', i, 'start_at', e.target.value)} />
                <input style={{ width: 96 }} placeholder="至今留空" value={String(r.end_at ?? '')} onChange={(e) => setRec('employment', i, 'end_at', e.target.value || null)} />
                <label className="muted chk">
                  <input type="checkbox" checked={Boolean(r.is_current)} onChange={(e) => setRec('employment', i, 'is_current', e.target.checked)} />
                  在职
                </label>
                <div className="spacer" />
                <button onClick={() => delRec('employment', i)}>删除</button>
              </div>
            </div>
          ))
        )}
        <p className="faint" style={{ marginBottom: 0 }}>公司写全称，表单和背调用的是全称。</p>
      </Fold>

      <Fold id="facts-cert" highlight={jump?.fold === 'facts-cert'} title="证书与语言" hint="过期的不会进简历">
        <div className="row">
          <div className="spacer" />
          <button onClick={() => addRec('certificate', { name: '', issued_at: '', expires_at: null })}>+ 证书</button>
          <button onClick={() => addRec('language', { language: '', exam: '', score: '' })}>+ 语言</button>
        </div>
        {profile.records.certificate.map((r, i) => (
          <div key={`c${i}`} className="reccard">
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <input style={{ minWidth: 220 }} placeholder="证书名称" value={String(r.name ?? '')} onChange={(e) => setRec('certificate', i, 'name', e.target.value)} />
              <input placeholder="颁发机构" value={String(r.issuer ?? '')} onChange={(e) => setRec('certificate', i, 'issuer', e.target.value)} />
              <input style={{ width: 110 }} placeholder="2023-05-10" value={String(r.issued_at ?? '')} onChange={(e) => setRec('certificate', i, 'issued_at', e.target.value)} />
              <input style={{ width: 110 }} placeholder="到期（可空）" value={String(r.expires_at ?? '')} onChange={(e) => setRec('certificate', i, 'expires_at', e.target.value || null)} />
              <div className="spacer" />
              <button onClick={() => delRec('certificate', i)}>删除</button>
            </div>
          </div>
        ))}
        {profile.records.language.map((r, i) => (
          <div key={`l${i}`} className="reccard">
            <div className="row">
              <input placeholder="语言（英语）" value={String(r.language ?? '')} onChange={(e) => setRec('language', i, 'language', e.target.value)} />
              <input placeholder="考试（CET-6）" value={String(r.exam ?? '')} onChange={(e) => setRec('language', i, 'exam', e.target.value)} />
              <input style={{ width: 90 }} placeholder="分数" value={String(r.score ?? '')} onChange={(e) => setRec('language', i, 'score', e.target.value)} />
              <div className="spacer" />
              <button onClick={() => delRec('language', i)}>删除</button>
            </div>
          </div>
        ))}
        {profile.records.certificate.length + profile.records.language.length === 0 && (
          <p className="faint">还没有。</p>
        )}
        <p className="faint" style={{ marginBottom: 0 }}>
          过期证书会被渲染层<b>直接剔除</b>，不是警告一下照样印上去。
        </p>
      </Fold>

      <Fold id="facts-intent" highlight={jump?.fold === 'facts-intent'} title="求职意向" hint="打分口径，以及网申要用的偏好">
        <table className="formtable">
          <tbody>
            <tr style={{ cursor: 'default' }}>
              <td className="flabel">我在找<Star /></td>
              <td>
                <div className="row" style={{ gap: 6 }}>
                  {(['实习', '校招', '社招'] as const).map((k) => (
                    <button
                      key={k}
                      className={(rubric.seeking ?? '社招') === k ? 'pick on' : 'pick'}
                      onClick={() => { setRubric((r) => ({ ...r, seeking: k })); setDirty(true); }}
                    >{k}</button>
                  ))}
                </div>
                <div className="faint">
                  它改的是打分口径：选实习或校招时，工作年限那一维不参与打分，
                  写明是另一类的岗位会沉底。
                </div>
              </td>
            </tr>
            <tr style={{ cursor: 'default' }}>
              <td className="flabel">职业方向</td>
              <td>
                <div className="row" style={{ gap: 6 }}>
                  {(v.domains ?? []).map((d) => (
                    <button
                      key={d.id}
                      className={(rubric.domain ?? 'swe') === d.id ? 'pick on' : 'pick'}
                      onClick={() => { setRubric((r) => ({ ...r, domain: d.id })); setDirty(true); }}
                      title={d.note}
                    >{d.name}</button>
                  ))}
                </div>
                <div className="faint">
                  {/* 只有一个实现时，与其藏起来假装没这回事，不如说清楚现状 ——
                      不然选了别的职业的人会以为这工具能用，填了半天才发现全是技术岗 */}
                  它决定职能选项、技能清单、以及能拿出什么样的证据。
                  {(v.domains ?? []).length <= 1 && (
                    <> <b>目前只实现了计算机。</b>打分、主张账本这些与职业无关，
                    换一个方向要补的是职能表和技能清单。</>
                  )}
                </div>
              </td>
            </tr>
            <tr style={{ cursor: 'default' }}>
              <td className="flabel">我的{v.domain?.skillLabel ?? '技术栈'}</td>
              <td>
                <StackPicker
                  value={rubric.stack ?? []}
                  catalog={v.stackCatalog ?? []}
                  onChange={(stack) => { setRubric((r) => ({ ...r, stack })); setDirty(true); }}
                />
                <div className="faint">
                  勾你<b>真能扛住追问</b>的，不是你听说过的。
                  {' '}
                  <b>可以留空。</b>留空就是这一维不参与打分，
                  权重会分给其他维度，而不是把每个岗位都判成「技术不匹配」。
                </div>
              </td>
            </tr>
            <tr style={{ cursor: 'default' }}>
              <td className="flabel">要投的职能</td>
              <td>
                <div className="picks">
                  {(v.roleChoices ?? []).map((o) => {
                    const on = (rubric.target_roles ?? []).includes(o.value);
                    return (
                      <button
                        key={o.value}
                        className={on ? 'pick on' : 'pick'}
                        onClick={() => {
                          const cur = rubric.target_roles ?? [];
                          setRubric((r) => ({
                            ...r,
                            target_roles: on ? cur.filter((x) => x !== o.value) : [...cur, o.value],
                          }));
                          setDirty(true);
                        }}
                      >{o.label}</button>
                    );
                  })}
                </div>
                <div className="faint">
                  留空 = 不限，但<b>建议勾</b>：销售岗的 JD 里没有技术词，
                  技术栈这一维会被判未知而排除，剩下的碰巧都匹配，它就拿着 80 分排到前面。
                </div>
              </td>
            </tr>
            <tr style={{ cursor: 'default' }}>
              <td className="flabel">期望城市</td>
              <td>
                <CityChips
                  value={rubric.cities ?? []}
                  provinces={v.provinces ?? []}
                  onChange={(cities) => { setRubric((r) => ({ ...r, cities })); setDirty(true); }}
                />
              </td>
            </tr>
            <tr style={{ cursor: 'default' }}>
              <td className="flabel">工作年限</td>
              <td>
                <input type="number" style={{ width: 90 }} value={rubric.exp_years ?? ''}
                  onChange={(e) => { setRubric((r) => ({ ...r, exp_years: e.target.value ? Number(e.target.value) : undefined })); setDirty(true); }} />
                <span className="faint" style={{ marginLeft: 8 }}>年</span>
              </td>
            </tr>
            <tr style={{ cursor: 'default' }}>
              <td className="flabel">月薪下限 / 目标</td>
              <td>
                <input type="number" style={{ width: 110 }} placeholder="45000" value={rubric.salary_floor_yuan ?? ''}
                  onChange={(e) => { setRubric((r) => ({ ...r, salary_floor_yuan: e.target.value ? Number(e.target.value) : undefined })); setDirty(true); }} />
                <span className="faint"> — </span>
                <input type="number" style={{ width: 110 }} placeholder="65000" value={rubric.salary_target_yuan ?? ''}
                  onChange={(e) => { setRubric((r) => ({ ...r, salary_target_yuan: e.target.value ? Number(e.target.value) : undefined })); setDirty(true); }} />
                <div className="faint">低于下限这一项记 0 分；到目标这一项满分。</div>
              </td>
            </tr>
            <tr style={{ cursor: 'default' }}>
              <td className="flabel">最高学历</td>
              <td>
                <select value={rubric.degree ?? ''} onChange={(e) => { setRubric((r) => ({ ...r, degree: e.target.value || undefined })); setDirty(true); }}>
                  <option value="">未填</option>
                  {['大专', '本科', '硕士', '博士'].map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </td>
            </tr>
            <tr style={{ cursor: 'default' }}>
              <td className="flabel">到岗时间</td>
              <td>
                <input style={{ width: 140 }} placeholder="2026-10-01" value={String(profile.preferences.available_from ?? '')}
                  onChange={(e) => setPref('available_from', e.target.value || undefined)} />
                <div className="faint">网申会问。自动填表不替你填这一项，只高亮出来。</div>
              </td>
            </tr>
          </tbody>
        </table>
        <p className="faint" style={{ marginBottom: 0 }}>
          权重、硬门槛、封顶规则在 rubric 文件里改。改它们等于改「什么样的岗位算好」。
        </p>
      </Fold>

      {/* 代码仓库只对能拿出 git 归因的职业域出现。
          对会计、设计、运营，「接一个仓库」这句话本身就没有意义 ——
          与其摆一个他们永远用不上的入口，不如不出现。 */}
      {v.domain?.evidence?.codeRepos && (
        <Fold
          id="facts-repos"
          title="代码仓库"
          hint="主张的代码证据来源"
        >
          {/* 主张工作台就在下面 —— 解读完直接滚过去确认，不用换面板 */}
          <Repos onClaims={() => document.getElementById('claims-anchor')?.scrollIntoView({ behavior: 'smooth' })} />
        </Fold>
      )}

      <div id="claims-anchor">
        <Fold id="facts-claims" title="主张账本" hint="简历上的每一句都指回这里的一条" defaultOpen>
          <Claims onChanged={props.onChanged} />
        </Fold>
      </div>

      <p className="faint" style={{ margin: '4px 0 20px' }}>
        点「保存」写入本机，点「同步进库」让打分和简历用上新值。数据只在你这台机器上。
      </p>
    </>
  );
}
