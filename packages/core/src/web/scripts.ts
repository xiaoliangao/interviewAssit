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
 *   - 不点任何按钮：没有 `.click()`，也没有 submit。投递永远由人在页面里完成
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
