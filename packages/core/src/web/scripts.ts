/**
 * 内置浏览器在页面里跑的 JS 片段（DESIGN §4.2 ⑤）。
 *
 * **两个平台共用这一份。** macOS 的 WKWebView 在隔离世界（`WKContentWorld.defaultClient`）
 * 里跑它们，将来 Windows 的 WebView2 跑同样的字符串。外壳只负责「把这段字交给页面、
 * 把返回值交回来」，一个选择器都不写 —— 否则两个平台各抄一份，抄本会漂移。
 *
 * 写这些片段的规矩，每一条都是「零注入」的具体形状：
 *   - 只读 DOM、只往表单控件里写值、只加一个 `data-cv-ref` 属性。不改页面自己的脚本，
 *     不包 `fetch` / `XMLHttpRequest`，不发任何请求 —— 那是可被检测的注入
 *   - 片段里不点任何东西：没有 `.click()`，也没有 submit。助手要点的时候，片段只算出
 *     「点在哪」（`CLICK_POINT_JS`），由外壳往网页视图上发一次真的鼠标事件 —— 页面收到的是
 *     `isTrusted` 的点击，和人点的一样；脚本派出来的点击页面一眼就认得出（2026-10-04 起）
 *   - 返回值必须能 JSON 化：外壳把它原样交回 sidecar
 *   - 同步执行，不返回 Promise：WKWebView 的 `evaluateJavaScript` 不等 Promise
 *
 * `tests/web-scripts.test.ts` 用 Node vm + 手写 DOM 桩跑这些片段；
 * `tests/protocol.test.ts` 扫源码拦 fetch / XHR / click。
 */

const J = (v: unknown): string => JSON.stringify(v);

/** `@e12` 这种形状才放行。ref 会拼进选择器，不能让一个怪字符串变成一段脚本 */
export function assertRef(ref: string): string {
  if (!/^@e\d{1,5}$/.test(ref)) throw new Error(`不是 snapshot 给出的 ref：${ref}`);
  return ref;
}

/**
 * 抽出页面上可填的表单控件，带 `@e` 引用（字段见 `bridge/types.ts` 的 `ElementRef`）。
 *
 * 只收 input / textarea / select —— 按钮不给 ref。拿不到 ref 的东西就点不了，
 * 「侧栏不点页面」在这里就落了地，不靠后面的人记得。
 *
 * 每次 snapshot 先把上一轮的 `data-cv-ref` 全部摘掉：ref 只在最近一次 snapshot 内有效，
 * 页面变了还照旧 ref 填下去，是填表工具最危险的失败方式。
 *
 * 文件框不按可见性过滤 —— 网申页的文件框几乎都是藏起来、由一个好看的按钮代点的。
 */
export function SNAPSHOT_JS(limit = 300): string {
  return `(() => {
  const LIMIT = ${J(Math.max(1, Math.floor(limit)))};
  const clean = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const short = (s) => { const t = clean(s); return t && t.length <= 40 ? t : ''; };
  // 控件自己的字不算：<label>学历 <select>…</select></label> 的 textContent 里有全部选项
  const ownText = (node, skip) => {
    let out = '';
    for (const c of Array.from(node.childNodes || [])) {
      if (c.nodeType === 3) { out += c.nodeValue || ''; continue; }
      if (c.nodeType !== 1 || c === skip) continue;
      const t = c.tagName.toLowerCase();
      if (t === 'select' || t === 'textarea' || t === 'input' || t === 'script' || t === 'style') continue;
      // 藏着的不算：Lever 把地点建议列表、「No location」藏在同一个 <label> 里，字段名成了「Current location ✱ No location」
      const st = typeof getComputedStyle === 'function' ? getComputedStyle(c) : null;
      if (c.hidden || (st && st.display === 'none')) continue;
      out += ' ' + ownText(c, skip) + ' ';
    }
    return out;
  };
  const labelOf = (el) => {
    const id = el.getAttribute('id');
    if (id) {
      for (const l of Array.from(document.querySelectorAll('label'))) {
        if (l.getAttribute('for') === id) { const t = clean(ownText(l, el)); if (t) return t; }
      }
    }
    const wrap = el.closest ? el.closest('label') : null;
    if (wrap) { const t = clean(ownText(wrap, el)); if (t) return t; }
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria;
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = clean(by.split(/\\s+/).map((i) => {
        const n = document.getElementById(i); return n ? n.textContent : '';
      }).join(' '));
      if (t) return t;
    }
    return '';
  };
  // 中文站的字段名常常只写在旁边的 div 里：先看前一个兄弟，再看父节点里自己的字。
  // 前一个兄弟本身是控件时不算 ——「出生年月 [年▾][月▾]」里，月份框旁边是年份框的全部选项
  const CONTROL = ['input', 'select', 'textarea'];
  const nearbyOf = (el) => {
    const prev = el.previousElementSibling;
    if (prev && !CONTROL.includes(prev.tagName.toLowerCase())) { const t = short(prev.textContent); if (t) return t; }
    const parent = el.parentElement;
    if (parent) { const t = short(ownText(parent, el)); if (t) return t; }
    return '';
  };
  for (const old of Array.from(document.querySelectorAll('[data-cv-ref]'))) old.removeAttribute('data-cv-ref');
  const SKIP = ['hidden', 'submit', 'button', 'reset', 'image'];
  const out = [];
  for (const el of Array.from(document.querySelectorAll('input, textarea, select'))) {
    if (out.length >= LIMIT) break;
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? clean(el.getAttribute('type') || 'text').toLowerCase() : '';
    if (SKIP.includes(type) || el.disabled) continue;
    const ref = '@e' + (out.length + 1);
    el.setAttribute('data-cv-ref', ref);
    const item = { ref, tag };
    if (type) item.type = type;
    const name = el.getAttribute('name'); if (name) item.name = name;
    const id = el.getAttribute('id'); if (id) item.id = id;
    const label = labelOf(el); if (label) item.label = label;
    const ph = clean(el.getAttribute('placeholder')); if (ph) item.placeholder = ph;
    const near = nearbyOf(el); if (near) item.nearby = near;
    if (el.required || el.hasAttribute('required') || el.getAttribute('aria-required') === 'true') item.required = true;
    // 只读的输入框多半是自绘下拉框、日期框露在外面的那一层：写不进去，填表计划要事先知道
    if (el.readOnly || el.hasAttribute('readonly')) item.readonly = true;
    const max = parseInt(el.getAttribute('maxlength') || '', 10);
    if (max > 0) item.maxLength = max;
    if (tag === 'select') {
      item.options = Array.from(el.options).map((o) => clean(o.text));
      const o = el.options[el.selectedIndex];
      if (o && o.value !== '') item.value = clean(o.text);
    } else if (type === 'file') {
      if (el.files && el.files.length) item.value = el.files[0].name;
    } else if (type === 'checkbox' || type === 'radio') {
      if (el.checked) item.value = el.value || 'on';
    } else if (el.value) {
      item.value = el.value;
    }
    out.push(item);
  }
  return out;
})()`;
}

/**
 * 往一个控件里写值，**返回读回来的值**。写成功的断言是读回值，不是「调用没抛」。
 *
 * input / textarea 走原生 setter 再派 `input` + `change`：React 在节点上盖了一层
 * value 追踪，直接 `el.value = x` 时它以为值没变，受控组件不认。原生 setter 绕开的是
 * 那层追踪，不是页面的任何防护 —— 事件照样由页面自己的监听器收。
 * `<select>` 先按选项文字找、找不到再按 value 找。
 */
export function FILL_JS(ref: string, value: string): string {
  return `(() => {
  const ref = ${J(assertRef(ref))};
  const v = ${J(value)};
  const el = document.querySelector('[data-cv-ref="' + ref + '"]');
  if (!el) return { ok: false, error: '页面上找不到 ' + ref + '：页面变过，要重新 snapshot' };
  if (el.disabled || el.readOnly) return { ok: false, error: ref + ' 是只读的' };
  const tag = el.tagName.toLowerCase();
  const fire = (t) => el.dispatchEvent(new Event(t, { bubbles: true }));
  if (tag === 'select') {
    const opts = Array.from(el.options);
    const hit = opts.find((o) => o.text.replace(/\\s+/g, ' ').trim() === v) || opts.find((o) => o.value === v);
    if (!hit) return { ok: false, error: '没有「' + v + '」这个选项', options: opts.map((o) => o.text.trim()) };
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, hit.value);
    fire('input'); fire('change');
    const now = el.options[el.selectedIndex];
    return { ok: true, value: now ? now.text.replace(/\\s+/g, ' ').trim() : '' };
  }
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  if (tag === 'input' && ['file', 'checkbox', 'radio'].includes(type)) {
    return { ok: false, error: ref + ' 是 ' + type + '，不是写字的框' };
  }
  if (tag !== 'input' && tag !== 'textarea') return { ok: false, error: ref + ' 不是能写值的控件' };
  const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
  fire('input'); fire('change');
  // 边打边出建议的框有的只听按键（Lever 的地点框：input 事件一点反应没有，来一下 keydown 才去查）。
  // 补一对普通字符键，键名是最后一个字 —— 从不发回车（有的表单在输入框上听回车就提交）
  const k = v.slice(-1);
  if (k && k.trim()) { el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: k })); el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: k })); }
  return { ok: true, value: el.value };
})()`;
}

/**
 * 把字节递给文件框的函数体。参数 `ref, name, mime, base64` 由调用方绑定：
 * macOS 用 `callAsyncJavaScript(arguments:)` 传（字节不拼进脚本源码），
 * 别的平台用 `UPLOAD_JS` 拼成一个自调用函数。两条路跑的是同一段函数体。
 *
 * 走 DataTransfer 而不是 CDP 的 setFileInputFiles：React 受控组件听的是 input/change，
 * 后者会「文件进去了但页面状态没更新」。**返回 `el.files[0]` 的名字和大小** ——
 * 页面到底收没收下，看读回值，不看调用有没有抛。
 */
export const UPLOAD_BODY = `
  if (!/^@e\\d{1,5}$/.test(ref)) return { ok: false, error: '不是 snapshot 给出的 ref：' + ref };
  const el = document.querySelector('[data-cv-ref="' + ref + '"]');
  if (!el) return { ok: false, error: '页面上找不到 ' + ref + '：页面变过，要重新 snapshot' };
  if (el.tagName.toLowerCase() !== 'input' || (el.getAttribute('type') || '').toLowerCase() !== 'file') {
    return { ok: false, error: ref + ' 不是文件框' };
  }
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const dt = new DataTransfer();
  dt.items.add(new File([bytes], name, { type: mime }));
  el.files = dt.files;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  const f = el.files && el.files[0];
  return f ? { ok: true, name: f.name, size: f.size } : { ok: false, error: '页面没收下这个文件' };
`;

export function UPLOAD_JS(ref: string, name: string, mime: string, base64: string): string {
  return `((ref, name, mime, base64) => {${UPLOAD_BODY}})(${J(assertRef(ref))}, ${J(name)}, ${J(mime)}, ${J(base64)})`;
}

/** 页面正文与地址、标题。正文可能很长，调用方自己决定截多少 */
export const READ_TEXT_JS = `(() => ({
  url: location.href,
  title: document.title,
  text: (document.body && (document.body.innerText || document.body.textContent)) || '',
}))()`;

/** 只要地址和标题。认平台用它 —— 不为了一个 URL 把整页正文搬过来 */
export const READ_LOCATION_JS = `(() => ({ url: location.href, title: document.title }))()`;

/**
 * 页面结构大纲：标签、id、class、data-* 属性名、链接路径、短文本。给人看的 ——
 * 「别硬猜页面结构，去看一眼再改采集器」的那一眼，就是这份。BOSS 之类的站改版时，
 * 对着它写 `BOSS_DOM` 的选择器，不用拿用户的登录态去跑任何自动化。
 *
 * 不带正文：文本只留 24 字，连续 7 位以上的数字打成 #（手机号、工号之类）。
 * 同级超过 12 个只记前 12 个 —— 列表页有几十张卡片，看清一张的结构就够
 */
export function OUTLINE_JS(maxLines = 3000, maxDepth = 18): string {
  return `(() => {
  const out = [];
  const skip = new Set(['SCRIPT', 'STYLE', 'SVG', 'PATH', 'NOSCRIPT', 'LINK', 'META', 'TEMPLATE', 'IFRAME']);
  const short = (s) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, 24).replace(/\\d{7,}/g, '#');
  const leafy = /^(H[1-6]|LABEL|BUTTON|A|LI|SPAN|P|EM|B|STRONG|TD|TH|DT|DD)$/;
  const walk = (el, depth) => {
    if (out.length >= ${maxLines} || depth > ${maxDepth}) return;
    const tag = el.tagName;
    if (!tag || skip.has(tag)) return;
    let line = '  '.repeat(depth) + tag.toLowerCase();
    if (el.id) line += '#' + el.id;
    const cls = (typeof el.className === 'string' ? el.className : '').split(/\\s+/).filter(Boolean);
    if (cls.length) line += '.' + cls.slice(0, 6).join('.');
    const data = [];
    const names = el.getAttributeNames ? el.getAttributeNames() : Array.from(el.attributes || [], (a) => a.name);
    for (const name of names) {
      if (name.startsWith('data-') && name !== 'data-cv-ref') data.push(name);
    }
    if (data.length) line += ' [' + data.slice(0, 5).join(' ') + ']';
    if (tag === 'A') {
      const h = el.getAttribute('href') || '';
      if (h) line += ' → ' + h.split('?')[0].split('#')[0].slice(0, 80);
    }
    const kids = el.children ? Array.from(el.children) : [];
    if (!kids.length || leafy.test(tag)) {
      const t = short(el.innerText != null ? el.innerText : el.textContent);
      if (t) line += ' "' + t + '"';
    }
    out.push(line);
    const n = kids.length;
    for (const k of kids.slice(0, 12)) walk(k, depth + 1);
    if (n > 12) out.push('  '.repeat(depth + 1) + '… 同级还有 ' + (n - 12) + ' 个');
  };
  if (document.body) walk(document.body, 0);
  // 地址只留到路径：查询串里有会话令牌（BOSS 的 securityId 一长串），给开发者看的文件里不该有
  return { url: String(location.href).split(/[?#]/)[0], title: document.title, lines: out };
})()`;
}

/** 滚到底。滚动让页面自己去加载下一页 —— 工具不发请求，只让页面发 */
export const SCROLL_JS = `(() => {
  const h = (document.body && document.body.scrollHeight) || 0;
  window.scrollTo(0, h);
  return h;
})()`;


/** `@k12`：可点元素的 ref。和表单的 `@e` 分开 —— 表单 ref 只交给填写，这一种只交给点击 */
export function assertClickRef(ref: string): string {
  if (!/^@k\d{1,4}$/.test(ref)) throw new Error(`不是页面上列出的可点元素：${ref}`);
  return ref;
}

/**
 * 填网申时能点的编号多两种：`@o`（弹层里的选项、日期格子，见 `form-scripts.ts`）和 `@e`（点开下拉框、日期框外面那一层）。
 * 能不能点照样由 `clickVeto` 判；`@e` 只放行写字的框（见 `HostBrowserBridge.click` 的 `field`）
 */
export function assertPointRef(ref: string): string {
  if (!/^@[eko]\d{1,5}$/.test(ref)) throw new Error(`不是页面上列出的可点元素：${ref}`);
  return ref;
}

/** 可点元素。`submit` = 点了会提交表单（不给点），`inner` 见 `CLICK_POINT_JS` */
export interface Clickable {
  ref: string;
  tag: string;
  text: string;
  /** 去掉里面那些按钮、链接的字之后剩下的（一张卡片里压着「立即投递」时，判卡片本身能不能点看这个） */
  own?: string;
  href?: string;
  role?: string;
  submit?: boolean;
  /** 单选、勾选（含组件库画的）：点它就是选它 */
  toggle?: boolean;
  /** toggle 此刻选没选中 */
  checked?: boolean;
  /** 同一组单选的组号（同一个 radiogroup / *-group / 同名 radio） */
  group?: number;
  /** 在弹出的对话框里 */
  dialog?: boolean;
}

/**
 * 元素显示出来的字。`innerText` 是空串就当空，不退回 `textContent`：组件库的下拉框把选项藏在外壳肚子里
 * （display: none），textContent 会把十几个藏着的选项连成一串，当成「已选的值」交给模型 —— 2026-10-05 腾讯「学校名称」
 * 读成「浙江经济管理职工大学浙江理工大学…」，模型以为没选对、一步步重选，核对也拿这串字当「选上了」。
 * 外壳上没字时看它里面的输入框：可搜索下拉框选中的那项在输入框的 value 里，没选的有占位提示
 */
export const SHOWN_TEXT_FN = `const shownText = (el) => {
    const it = el.innerText;
    if (typeof it === 'string' && it.trim()) return it;
    if (typeof it !== 'string' && el.textContent && el.textContent.trim()) return el.textContent;
    const inp = el.querySelectorAll ? Array.from(el.querySelectorAll('input')).find((x) => !['checkbox', 'radio', 'file', 'hidden', 'submit', 'button', 'image', 'reset'].includes(String(x.getAttribute('type') || '').toLowerCase())) : null;
    if (inp && inp.value) return inp.value;
    return (inp && inp.getAttribute('placeholder')) || '';
  };`;

/**
 * 页面上能点的东西：岗位卡片、翻页、筛选、标签页、链接。给助手挑「点哪一个」。
 *
 * 认法：`a[href]`、`button`、几种 role、`onclick` 属性，加上计算样式是 `cursor: pointer` 的**最外层**元素 ——
 * 腾讯这类站的岗位卡片是一个挂了点击事件的 `li` / `div`，没有链接，只能这样认（cursor 会继承，
 * 所以父元素也是 pointer 的不再单算，不然一张卡片拆成十几个）。只收看得见、带字的。
 *
 * 提交表单的按钮标成 `submit`，core 不给点；投递、沟通、登录这类按钮由 core 按字筛掉（`clickVeto`）。
 * 每次列之前先摘掉上一轮的 `@k`：ref 只在最近一次列出来的那一页上有效
 */
export function CLICKABLES_JS(limit = 80): string {
  return `(() => {
  const LIMIT = ${J(Math.max(1, Math.floor(limit)))};
  const clean = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const style = (el) => (typeof getComputedStyle === 'function' ? getComputedStyle(el) : null);
  const pointer = (el) => { const st = el && el.nodeType === 1 ? style(el) : null; return !!st && st.cursor === 'pointer'; };
  const visible = (el) => {
    const st = style(el);
    if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return false;
    if (!el.getBoundingClientRect) return true;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const ROLES = ['button', 'link', 'tab', 'menuitem', 'option', 'treeitem', 'checkbox', 'radio', 'switch'];
  // 组件库画的筛选标签、勾选、分页：光标常是 default，点击事件挂在框架的根上、隔离世界里看不见（2026-10-05 快手招聘：
  // 「工程类」「杭州」是 ant-tag-checkable，助手翻了十几页都没找到筛选）。按组件库的类名认，不按哪个站认
  const UI = /(^|\\s)[a-z]+-(tag-checkable|checkable-tag|checkbox(-wrapper|-button)?|radio(-wrapper|-button)?|tabs-tab|tabs__item|pagination-item|menu-item|select-item-option)(\\s|$)/;
  // 原生单选、勾选：点的是它的 label（框本身是表单控件，不交给点击）。label 包着它，或者 for 指着它
  const boxOf = (el) => {
    if (el.tagName.toLowerCase() !== 'label') return null;
    const inner = el.querySelector ? el.querySelector('input[type=radio], input[type=checkbox]') : null;
    if (inner) return inner;
    const f = el.getAttribute('for');
    const t = f ? document.getElementById(f) : null;
    return t && t.tagName.toLowerCase() === 'input' && ['radio', 'checkbox'].includes((t.getAttribute('type') || '').toLowerCase()) ? t : null;
  };
  const semantic = (el) => {
    const t = el.tagName.toLowerCase();
    return (t === 'a' && el.hasAttribute('href')) || t === 'button' || ROLES.includes(el.getAttribute('role') || '') || el.hasAttribute('onclick')
      || UI.test(typeof el.className === 'string' ? el.className : '') || !!boxOf(el);
  };
  const TOGGLE = /(^|\\s)[a-z]+-(checkbox|radio|switch)(-wrapper|-button)?(\\s|$)/;
  const isToggle = (el) => ['radio', 'checkbox', 'switch'].includes(el.getAttribute('role') || '') || !!boxOf(el)
    || TOGGLE.test(typeof el.className === 'string' ? el.className : '');
  const checkedOf = (el) => {
    const box = boxOf(el) || (el.querySelector ? el.querySelector('input[type=radio], input[type=checkbox]') : null);
    if (box) return !!box.checked;
    if (el.getAttribute('aria-checked')) return el.getAttribute('aria-checked') === 'true';
    return (typeof el.className === 'string' ? el.className : '').split(/\\s+/).some((x) => /-checked$/.test(x) || x === 'is-checked');
  };
  const groups = [];
  const groupOf = (el) => {
    const box = boxOf(el) || (el.querySelector ? el.querySelector('input[type=radio]') : null);
    let g = el.closest ? el.closest('[role=radiogroup], [role=group]') : null;
    for (let p = el.parentElement; !g && p && p !== document.body; p = p.parentElement) {
      if ((typeof p.className === 'string' ? p.className : '').split(/\\s+/).some((x) => /-group$/.test(x))) g = p;
    }
    const key = g || (box && box.getAttribute('type') === 'radio' && box.getAttribute('name') ? 'name:' + box.getAttribute('name') : null);
    if (!key) return undefined;
    let i = groups.indexOf(key);
    if (i < 0) { groups.push(key); i = groups.length - 1; }
    return i + 1;
  };
  const isSubmit = (el) => {
    const t = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (t === 'input') return ['submit', 'image', 'reset'].includes(type);
    if (t !== 'button') return false;
    if (type === 'submit' || type === 'reset') return true;
    return !type && !!(el.closest && el.closest('form'));
  };
  ${SHOWN_TEXT_FN}
  const ownText = (el, text) => {
    let own = text;
    for (const c of Array.from(el.querySelectorAll('a[href], button, [role=button], [role=link]'))) {
      const t = clean(c.innerText || c.textContent);
      if (t) own = own.replace(t, ' ');
    }
    return clean(own);
  };
  // 对话框里的按钮（提交之后「确认投递吗？」）：自动投递只在对话框里点「确认」
  const DLG = /(^|[\s_-])(modal|dialog|popconfirm|message-?box|messagebox)([\s_-]|$)/i;
  const inDialog = (el) => {
    if (el.closest && el.closest('[role=dialog], [role=alertdialog], [aria-modal=true]')) return true;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (DLG.test(typeof p.className === 'string' ? p.className : '')) return true;
    }
    return false;
  };
  // <input type=submit value="提交报名">：字在 value 里。只收按钮那两种，别的输入框不是可点元素
  const buttonInput = (el) => el.tagName.toLowerCase() === 'input' && ['submit', 'button'].includes((el.getAttribute('type') || '').toLowerCase());
  for (const old of Array.from(document.querySelectorAll('[data-cv-ref^="@k"]'))) old.removeAttribute('data-cv-ref');
  const out = [];
  const root = document.body || document;
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (out.length >= LIMIT) break;
    const tag = el.tagName.toLowerCase();
    if (['select', 'textarea', 'option', 'script', 'style', 'html', 'body'].includes(tag)) continue;
    if (tag === 'input' && !buttonInput(el)) continue;
    if (tag !== 'input' && !semantic(el) && !(pointer(el) && !pointer(el.parentElement))) continue;
    if (!visible(el)) continue;
    const text = clean(el.getAttribute('aria-label') || (tag === 'input' ? el.value || el.getAttribute('value') : '') || shownText(el) || el.getAttribute('title')).slice(0, 120);
    if (!text) continue;
    const ref = '@k' + (out.length + 1);
    el.setAttribute('data-cv-ref', ref);
    const item = { ref, tag, text };
    const own = ownText(el, text); if (own !== text) item.own = own;
    const href = el.getAttribute('href'); if (href) item.href = href;
    const role = el.getAttribute('role'); if (role) item.role = role;
    if (isSubmit(el)) item.submit = true;
    if (inDialog(el)) item.dialog = true;
    if (isToggle(el)) {
      item.toggle = true;
      item.checked = checkedOf(el);
      const g = groupOf(el); if (g) item.group = g;
    }
    out.push(item);
  }
  return { url: location.href, title: document.title, items: out };
})()`;
}

/**
 * 算出点一个可点元素时鼠标该落在哪（视口坐标，CSS 像素），**不点**。
 *
 * 先滚到元素露出来；落点优先取元素可见部分的中心，若那里压着卡片里面的另一个控件（「立即投递」常常就在卡片右边），
 * 换到左上那一块再试 —— 都压着就把那个控件的字交回去，由 core 判能不能点。落点处最上面的元素必须是它自己或它里面的东西：
 * 被弹层盖住的元素，点下去点到的是弹层。落点在中心附近抖几个像素，人点不会每次都正中
 */
/** `measureOnly`：第二遍只量不滚（第一遍滚过了，见下面 scrolled 那一段） */
export function CLICK_POINT_JS(ref: string, measureOnly = false): string {
  return `(() => {
  const ref = ${J(assertPointRef(ref))};
  const measureOnly = ${measureOnly ? 'true' : 'false'};
  const clean = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  ${SHOWN_TEXT_FN}
  const el = document.querySelector('[data-cv-ref="' + ref + '"]');
  if (!el) return { ok: false, error: '页面上找不到 ' + ref + '：页面已变化' };
  // 滚到视口的上部，不滚到正中：内置浏览器全览时，页面以为的视口（innerHeight）可能比屏幕上露出来的那一块高
  // （2026-10-04 真跑腾讯：视口 1957 高、露出来 1317），滚到正中的卡片落在露出来的那一块下面。上部总是露着的。
  // 露出来多高按排版视口（clientHeight）算：全览时它和露出来的那一块一样高、或者更矮，1:1 时等于 innerHeight。
  // 往回滚只滚到元素在上部为止 —— 页面到底了 scrollIntoView 滚不到顶，再固定往回滚一截会把它推出露出来的那一块（2026-10-05）
  const vw = window.innerWidth;
  const vh = Math.min(window.innerHeight, (document.documentElement && document.documentElement.clientHeight) || window.innerHeight);
  const r0 = el.getBoundingClientRect();
  let scrolled = false;
  // 往回挪、躲吸顶栏要推的是真正在滚的那一层：字节的申请表滚的是页面里一个容器，window.scrollBy 推不动它 ——
  // scrollIntoView 把格子滚到顶、压在吸顶页头底下，之后怎么挪都不动，每一格都「被遮住」（2026-10-05）
  const scroller = (() => {
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const st = getComputedStyle(p);
      if (st && /(auto|scroll|overlay)/.test(st.overflowY || '') && p.scrollHeight > p.clientHeight + 4) return p;
    }
    return null;
  })();
  const nudge = (dy) => {
    if (scroller) { if (typeof scroller.scrollBy === 'function') scroller.scrollBy(0, dy); else scroller.scrollTop += dy; }
    else if (window.scrollBy) window.scrollBy(0, dy);
  };
  if (!measureOnly && (r0.top < vh * 0.12 || r0.bottom > vh * 0.5)) {
    if (el.scrollIntoView) el.scrollIntoView({ block: 'start', inline: 'nearest' });
    const r1 = el.getBoundingClientRect();
    if (r1.top < vh * 0.2) nudge(-Math.round(vh * 0.2 - r1.top));
    scrolled = true;
  }
  // 钉在页面上的东西（吸顶的页头、底部的浮条）压着它：挪到它们露出来的那一边。
  // 2026-10-05 腾讯校招：「投递简历」滚到上部，正好落在吸顶页头底下，点不着
  if (!measureOnly && document.elementFromPoint) {
    const rr = el.getBoundingClientRect();
    const hit = document.elementFromPoint(Math.round(rr.left + rr.width / 2), Math.round(rr.top + Math.min(rr.height / 2, 12)));
    let cover = null;
    for (let p = hit; p && p !== document.body && hit !== el && !el.contains(hit); p = p.parentElement) {
      const st = getComputedStyle(p);
      if (st && (st.position === 'fixed' || st.position === 'sticky')) { cover = p.getBoundingClientRect(); break; }
    }
    if (cover) {
      // 盖着它的在视口上半截就是吸顶栏，往下挪到它底下；在下半截是底部浮条，往上挪。
      // 不比两者的中线：格子整个落在页头那一带里时（字节），格子的中线反而在页头中线上面，会往反方向挪
      if (cover.top + cover.height / 2 < vh / 2) nudge(-Math.round(cover.bottom - rr.top + 16));
      else nudge(Math.round(rr.bottom - cover.top + 16));
      scrolled = true;
    }
  }
  // 滚过了就先不报坐标：全览时页面滚动的上限和画出来的上限不是一个数，WebKit 过一拍才把滚动位置拉回来，
  // 这时量的坐标会差一截（2026-10-05，点到了卡片上方）。调用方等一拍再问一次
  if (scrolled) return { ok: false, scrolled: true };
  const r = el.getBoundingClientRect();
  const left = Math.max(r.left, 0), right = Math.min(r.right, vw), top = Math.max(r.top, 0), bottom = Math.min(r.bottom, vh);
  if (right - left < 2 || bottom - top < 2) return { ok: false, error: ref + ' 不在可见区域' };
  const CONTROL = 'a[href], button, input, select, textarea, [role=button], [role=link], [onclick]';
  const w = right - left, h = bottom - top;
  const spots = [[left + w / 2, top + h / 2], [left + Math.min(40, w / 4), top + Math.min(16, h / 3)], [left + w / 4, top + h / 2]];
  // 字的取法和 CLICKABLES_JS 一样：core 拿它和列出来时的字比，对不上就当页面变了
  // 交给外壳的坐标相对「看得见的那一块」（visual viewport），连同它有多宽（CSS 像素）：外壳拿网页视图的宽度除以它就是缩放，
  // 不去问 WebKit 的 magnification —— 2026-10-04 真跑腾讯：它报 1.0，页面实际按 0.67 排，点到了右边一大截以外
  const vv = window.visualViewport;
  const at = (x, y) => ({ x: x - (vv ? vv.offsetLeft : 0), y: y - (vv ? vv.offsetTop : 0), vw: vv ? vv.width : vw });
  const isInput = el.tagName.toLowerCase() === 'input';
  const text = clean(el.getAttribute('aria-label') || (isInput && ['submit', 'button'].includes(String(el.getAttribute('type') || '').toLowerCase()) ? el.value || el.getAttribute('value') : '') || shownText(el) || el.getAttribute('title')).slice(0, 120);
  let own = text;
  for (const c of Array.from(el.querySelectorAll('a[href], button, [role=button], [role=link]'))) {
    const t = clean(c.innerText || c.textContent);
    if (t) own = own.replace(t, ' ');
  }
  const self = { tag: el.tagName.toLowerCase(), text, own: clean(own), href: el.getAttribute('href') || '' };
  const DLG = /(^|[\s_-])(modal|dialog|popconfirm|message-?box|messagebox)([\s_-]|$)/i;
  if (el.closest && el.closest('[role=dialog], [role=alertdialog], [aria-modal=true]')) self.dialog = true;
  for (let p = el.parentElement; !self.dialog && p && p !== document.body; p = p.parentElement) {
    if (DLG.test(typeof p.className === 'string' ? p.className : '')) self.dialog = true;
  }
  if (self.tag === 'input') self.type = String(el.getAttribute('type') || 'text').toLowerCase();
  // 单选、勾选的字不按长短放过：一句很长的「我已阅读并同意……」照样是同意
  const forBox = el.tagName.toLowerCase() === 'label' && el.getAttribute('for') ? document.getElementById(el.getAttribute('for')) : null;
  if (['radio', 'checkbox', 'switch'].includes(el.getAttribute('role') || '') || el.querySelector('input[type=radio], input[type=checkbox]')
    || (forBox && ['radio', 'checkbox'].includes(String(forBox.getAttribute('type') || '').toLowerCase()))
    || /(^|\\s)[a-z]+-(checkbox|radio|switch)(-wrapper|-button)?(\\s|$)/.test(typeof el.className === 'string' ? el.className : '')) self.toggle = true;
  let firstInner = null;
  // 点输入框外面那一层（@e）时，盖在它上面的占位字（Element 的可搜索下拉框把「请选择」叠在输入框上）也算点中：
  // 只认同一个控件里的 —— 往上三层之内、那一层不超过一个表单项的大小（Element 的搜索框只有 11 像素宽，
  // 外面那层有 400 宽，按输入框的倍数算会把它拦下，2026-10-05）。蒙层、弹窗比这大得多，也不在这三层里
  const fieldRef = /^@e/.test(ref);
  const sameWidget = (hit) => {
    if (!fieldRef) return false;
    let p = el.parentElement;
    for (let i = 0; p && i < 3; i++, p = p.parentElement) {
      if (p.contains(hit)) { const b = p.getBoundingClientRect(); return b.width <= Math.max(r.width * 2 + 80, 720) && b.height <= Math.max(r.height * 2 + 40, 90); }
    }
    return false;
  };
  for (const [x0, y0] of spots) {
    const x = Math.round(x0 + (Math.random() - 0.5) * Math.min(8, w / 5));
    const y = Math.round(y0 + (Math.random() - 0.5) * Math.min(6, h / 5));
    const hit = document.elementFromPoint ? document.elementFromPoint(x, y) : el;
    if (!hit || (hit !== el && !el.contains(hit) && !sameWidget(hit))) continue;
    const c = hit.closest ? hit.closest(CONTROL) : null;
    if (c && c !== el && el.contains(c)) {
      firstInner = firstInner || { x, y, inner: { tag: c.tagName.toLowerCase(), text: clean(c.getAttribute('aria-label') || c.innerText || c.value || c.textContent).slice(0, 60), href: c.getAttribute('href') || '' } };
      continue;
    }
    return Object.assign({ ok: true }, at(x, y), self);
  }
  // 每个落点都压着卡片里面的控件：交回第一个落点和那个控件的字，能不能点由 core 判
  if (firstInner) return Object.assign({ ok: true }, self, at(firstInner.x, firstInner.y), { inner: firstInner.inner });
  // 说出是谁挡着：「被其它元素遮住」查不下去（2026-10-05 字节的申请表：几格下拉、日期都报遮住，不知道是什么）
  const over = document.elementFromPoint ? document.elementFromPoint(Math.round(left + w / 2), Math.round(top + h / 2)) : null;
  let who = '';
  if (over) {
    let fixed = '';
    for (let p = over; p && p !== document.body; p = p.parentElement) {
      const st = getComputedStyle(p);
      if (st && (st.position === 'fixed' || st.position === 'sticky')) { fixed = ' ' + st.position; break; }
    }
    const cls = (typeof over.className === 'string' ? over.className : '').split(/\\s+/).filter(Boolean).slice(0, 2).join('.');
    const said = clean(over.innerText || '').slice(0, 20);
    who = '：' + over.tagName.toLowerCase() + (cls ? '.' + cls : '') + fixed + (said ? '「' + said + '」' : '');
  }
  return { ok: false, error: ref + ' 被其它元素遮住' + who };
})()`;
}
