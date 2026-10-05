/**
 * 助手填网申时在页面里跑的几段 JS（2026-10-05）。规矩同 `scripts.ts`：只读 DOM、只往表单控件里写值、
 * 只加 `data-cv-ref`，不点（点是外壳送的真鼠标事件）、不发请求、同步返回。
 *
 * 三种编号共用 `data-cv-ref` 这一个属性，前缀分开：`@e` 表单控件（SNAPSHOT_JS）、`@k` 可点元素（CLICKABLES_JS）、
 * `@o` 弹层里的选项和日期格子（这里的两段）。每段只摘自己那一种，互不清掉。
 */

const J = (v: unknown): string => JSON.stringify(v);

/** 共用的几个小函数。看得见 = 有盒子、没被 display / visibility 藏起来、不是 0×0 的裁剪框 */
const HELPERS = `
  const clean = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const style = (el) => (typeof getComputedStyle === 'function' ? getComputedStyle(el) : null);
  const shown = (el) => {
    const st = style(el);
    if (st && (st.display === 'none' || st.visibility === 'hidden')) return false;
    if (!el.getBoundingClientRect) return true;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const tokens = (el) => (typeof el.className === 'string' ? el.className : (el.getAttribute && el.getAttribute('class')) || '').split(/\\s+/).filter(Boolean);
`;

/**
 * 表单按页面顺序摊成一行一行：字、`@e` 控件、`@k` 可点元素交错排着。先跑 SNAPSHOT_JS、再跑 CLICKABLES_JS，
 * 两种编号都挂上之后再跑它 —— 它只读编号，不发编号。
 *
 * 为什么要顺序：自绘下拉框外面那层（「请选择」）自己不带字段名，字段名是它前面那一行字；
 * 两段教育经历里同名的「学校名称」，靠前面那行「教育经历 2」分得开。只给一张控件清单，模型分不出来。
 *
 * 一个 `@k` 里只装着一两个输入框（下拉框外壳里那个搜索框）就当一格，里面的 `@e` 记在 `inner` 上；
 * 装着更多的（整块可点的卡片）照常往里走。藏起来的文件框也列（网申页的文件框几乎都藏着）
 */
export function FORM_OUTLINE_JS(maxLines = 600): string {
  return `(() => {
  const MAX = ${J(Math.max(20, Math.floor(maxLines)))};
  ${HELPERS}
  const SKIP = ['script', 'style', 'noscript', 'template', 'svg', 'option', 'select', 'textarea', 'iframe', 'head'];
  // 这一格是什么控件：日期框、下拉框（组件库画的）。按自己和往上几层的类名、角色认 —— 外面那层输入框
  // 常常可写，但写进去的字组件不认（antd 的日期框要失焦才收、范围框写了也不收），得点开面板选
  const DATE = /(picker|date-editor|datepicker|date-picker|calendar|daterange|date-range|monthrange)/;
  const SELECT = /(^|-)(select|cascader|dropdown|autocomplete|auto-complete|combobox|tree-select)(-|_|$)/;
  const NOT_SELECT = /upload/;
  const widget = (el) => {
    let date = false, select = false;
    if (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-haspopup')) select = true;
    // 手机号、邮箱这类框不是下拉框：Greenhouse 的手机号外面包着国际区号组件（iti--allow-dropdown），
    // 按往上几层的类名认就成了「下拉框」，打开没有选项、一格填不上（2026-10-05 真跑）
    else if (el.tagName.toLowerCase() === 'input' && ['tel', 'email', 'url', 'number', 'password'].includes(String(el.getAttribute('type') || '').toLowerCase())) return undefined;
    for (let p = el, i = 0; p && p !== document.body && i < 5; p = p.parentElement, i++) {
      const t = tokens(p);
      if (t.some((x) => DATE.test(x) && !/color/.test(x))) date = true;
      if (t.some((x) => SELECT.test(x) && !NOT_SELECT.test(x))) select = true;
    }
    return date ? 'date' : select ? 'select' : undefined;
  };
  // 多选下拉框选上的那几项画成输入框前面的小标签（Element 的 el-tag、antd 的 selection-item）。当成正文列出来，
  // 输入框本身读着是空的，模型就一遍遍重选；字段名还会被认成最后那个标签（2026-10-05 腾讯「期望工作城市」被叫成「上海」）。
  // 所以标签的字不进正文，挂在那一格上当它的值
  const CHIP = /(^|-|_)(tag|chip|selection-item|tags-text)(-|_|$)/;
  const isChip = (el) => tokens(el).some((x) => CHIP.test(x) && !/close|remove|icon/.test(x));
  // 单选的值（react-select 的 single-value）和「Select...」这种占位提示：也不进正文，值挂在那一格上
  const PH = /^(请选择|请输入|请搜索|选择|输入|可多选|--|select|choose|please)/i;
  const isPlaceholder = (el) => tokens(el).some((x) => /placeholder/i.test(x)) && PH.test(clean(el.innerText || ''));
  const isValue = (el) => tokens(el).some((x) => /single-?value|selected-?value/i.test(x));
  // 装着某个输入框的下拉外壳（往上六层里最外面那个带下拉类名、只装着一个输入框的）
  const fieldBox = (el) => {
    let box = null;
    for (let p = el, i = 0; p && p !== document.body && i < 6; p = p.parentElement, i++) {
      if (p.querySelector && p.querySelectorAll('[data-cv-ref^="@e"]').length > 1) break;
      if (tokens(p).some((x) => SELECT.test(x) && !NOT_SELECT.test(x)) && p.querySelector('[data-cv-ref^="@e"]')) box = p;
    }
    return box;
  };
  const selectBox = (el) => {
    for (let p = el, i = 0; p && p !== document.body && i < 6; p = p.parentElement, i++) {
      if (tokens(p).some((x) => SELECT.test(x) && !NOT_SELECT.test(x))) return p;
    }
    return null;
  };
  const chipsOf = (el) => {
    const box = selectBox(el);
    if (!box) return [];
    const found = Array.from(box.querySelectorAll('*')).filter((x) => isChip(x) && shown(x) && !Array.from(x.querySelectorAll('*')).some(isChip));
    const chips = found.map((x) => clean(x.innerText || x.textContent)).filter(Boolean).slice(0, 12);
    if (chips.length) return chips;
    // 单选的组件库下拉框（react-select）：选上的字画在输入框旁边的一个 div 里，输入框本身是空的 ——
    // 取装着这一个输入框、一格大小的最外层那个外壳显示的字，去掉占位提示（「Select...」）
    // 往上找到装着字段名（<label>、aria-labelledby 指的那个）的那一层就停：Greenhouse 的 select__container 里连字段名一起装着
    const by = (el.getAttribute('aria-labelledby') || '').split(/\\s+/).map((i) => i && document.getElementById(i)).filter(Boolean);
    let top = null;
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < 6; p = p.parentElement, i++) {
      const r = p.getBoundingClientRect ? p.getBoundingClientRect() : { width: 0, height: 0 };
      if (r.height > 90 || r.width > 900) break;
      if (p.querySelectorAll('[data-cv-ref^="@e"]').length > 1) break;
      if (p.querySelector('label') || by.some((x) => p.contains(x))) break;
      if (tokens(p).some((x) => SELECT.test(x) && !NOT_SELECT.test(x))) top = p;
    }
    if (!top) return [];
    let text = clean(top.innerText || '');
    for (const ph of Array.from(top.querySelectorAll('*')).filter(isPlaceholder)) {
      const t = clean(ph.innerText || ''); if (t) text = clean(text.replace(t, ' '));
    }
    return text && text.length <= 60 ? [text] : [];
  };
  const hints = {};
  const chips = {};
  const out = [];
  let buf = '';
  const flush = () => { const s = clean(buf); if (s) out.push({ t: 'text', s: s.slice(0, 80) }); buf = ''; };
  const walk = (el) => {
    if (out.length >= MAX) return;
    const tag = el.tagName.toLowerCase();
    const ref = el.getAttribute('data-cv-ref') || '';
    if (/^@e/.test(ref) && tag === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'file') {
      flush(); out.push({ t: 'ref', ref }); return;
    }
    if (/^@[ek]/.test(ref) && tag !== 'select' && tag !== 'textarea') { const w = widget(el); if (w) hints[ref] = w; }
    if (SKIP.includes(tag) && !/^@e/.test(ref)) return;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return;
    const st = style(el);
    if (st && (st.display === 'none' || st.visibility === 'hidden')) return;
    if (el.getBoundingClientRect && st && st.overflow === 'hidden') {
      const r = el.getBoundingClientRect();
      if (r.width < 1 && r.height < 1) return;
    }
    const block = !st || !String(st.display || 'block').startsWith('inline');
    if ((isChip(el) || isValue(el) || isPlaceholder(el)) && selectBox(el)) return;
    if (block) flush();
    if (/^@e/.test(ref)) {
      flush(); out.push({ t: 'ref', ref });
      if (hints[ref] === 'select') { const c = chipsOf(el); if (c.length) chips[ref] = c; }
      return;
    }
    if (/^@k/.test(ref)) {
      const inner = Array.from(el.querySelectorAll('[data-cv-ref^="@e"]'));
      // 下拉框外壳里那颗展开钮（react-select 的「Toggle flyout」）：这一格已经由里面的输入框代表了，
      // 再列一行「下拉框 =「Toggle flyout」」，模型会当成这一格已经有值
      if (!inner.length && fieldBox(el)) return;
      const big = inner.length > 2 || inner.some((x) => x.tagName.toLowerCase() !== 'input');
      flush();
      out.push({ t: 'ref', ref, inner: big ? [] : inner.map((x) => x.getAttribute('data-cv-ref')) });
      for (const x of inner) { const w = widget(x); if (w) hints[x.getAttribute('data-cv-ref')] = w; }
      if (!big) return;
    }
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === 3) buf += ' ' + c.nodeValue;
      else if (c.nodeType === 1) walk(c);
    }
    if (block) flush();
  };
  if (document.body) walk(document.body);
  flush();
  // 页面上开着对话框时别派 Escape：antd 的对话框按 Escape 就关，表单跟着没了
  const dialog = Array.from(document.querySelectorAll('[role=dialog], [aria-modal=true]')).some((d) => shown(d));
  return { url: location.href, title: document.title, lines: out, hints, chips, dialog };
})()`;
}

/**
 * 弹层里的选项：下拉框、级联、搜索建议。给每个挂 `@o`，交回字、选没选中、在第几列（级联一列一列往右长）。
 *
 * 认法按角色（option / menuitem / treeitem）和组件库的类名（`*-select-item-option`、`el-select-dropdown__item`、
 * `*-cascader-menu-item`…），外加「浮层里列表的 li」—— 自己画的下拉框没有角色也没有组件库类名，
 * 但几乎都是一个绝对定位的框里装着一列 li。浮层这一条会把页头的导航菜单也认进来，所以每条带 `sig`，
 * 调用方拿点开之前和之后两次的结果比，只认新冒出来的
 */
export function OPTIONS_JS(limit = 200): string {
  return `(() => {
  const LIMIT = ${J(Math.max(1, Math.floor(limit)))};
  ${HELPERS}
  for (const old of Array.from(document.querySelectorAll('[data-cv-ref^="@o"]'))) old.removeAttribute('data-cv-ref');
  const ROLES = ['option', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'treeitem'];
  // 组件库的选项类名，逐个写出来：「含 select、以 item 结尾」这种宽口径会把 ant-select-in-form-item（下拉框外壳本身）也认成选项
  // 前面可以是「-」也可以是「_」：BEM 写法的组件库（飞书招聘、字节用的 UD：ud__select__list__item）前缀是双下划线（2026-10-05）
  const CLS = (t) => /(^|[-_])(select-item-option|select-option|select-dropdown__item|select__list__item|select-list-item|cascader-menu-item|cascader-node|cascader-option|cascader-list-item|cascader__item|autocomplete-item|autocomplete-suggestion__item|suggestion-item|dropdown-menu-item|dropdown-item|dropdown__item|option-item|listbox-item|option|tree__node__label|tree-node-label|tree__title|tree-title|tree-node-content-wrapper|tree__node-content-wrapper)$/.test(t);
  const LIST = /(suggest|dropdown|select|listbox|option|popup|popper|cascader|complete|menu)/;
  const floating = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const st = style(p);
      if (st && (st.position === 'absolute' || st.position === 'fixed')) return true;
    }
    return false;
  };
  // 页面上的目录、锚点导航、标签页不是选项：腾讯校招的简历页左边钉着一列「基础信息 / 教育经历 …」（position: fixed），
  // 点开一个下拉框时页面一滚，当前那一项换了高亮，它就像是新冒出来的选项（2026-10-05）
  const NAVCLS = /(^|[\s_-])(anchor|toc|catalog|catalogue|steps?|navs?|navbar|navigation|tabs?|breadcrumb|sidebar|side-?menu)([\s_-]|$)/i;
  const navLike = (el) => {
    if (el.closest && el.closest('nav, [role=navigation], [role=tablist], [role=tab]')) return true;
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      if (NAVCLS.test(typeof p.className === 'string' ? p.className : '')) return true;
      if (p.tagName && p.tagName.toLowerCase() === 'a' && (p.getAttribute('href') || '').startsWith('#')) return true;
    }
    return !!(el.querySelector && el.querySelector('a[href^="#"]'));
  };
  // 自己写的建议列表（Lever 的地点框）：浮层里一排同类的 div，没有角色、不是 li、类名也不是组件库的。
  // 认法：父元素的类名像结果列表、在浮层里、有同标签同类名的兄弟（像「结果 / 建议」的父元素一个就够）
  const RESULTS_STRONG = /(result|suggest|complete|typeahead)/;
  // 不收「menu」：字节吸顶页头的导航是 div.menu-wrapper 底下一排 div.menu-item，也浮着、也同类（2026-10-05 被当成了「学历」的选项）
  const RESULTS = /(result|suggest|complete|typeahead|dropdown|options|listbox|popup|popper)/;
  // 弹层是绝对定位的（挂在 body 底下或者控件旁边）；fixed 的多半是吸顶栏、底部浮条
  const absolute = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const st = style(p);
      if (st && st.position === 'fixed') return false;
      if (st && st.position === 'absolute') return true;
    }
    return false;
  };
  const stableCls = (x) => tokens(x).filter((t) => !/(active|current|selected|checked|hover|focus|highlight)/i.test(t) && !/^is-/.test(t)).join(' ');
  // 下拉框外壳里已经选上的那几个标签不是选项：字节的「期望工作地点」选了杭州，外壳上那个「杭州」标签被认成了第二列，
  // 多选的第二项「上海」就去那一列里找（2026-10-05）。外壳的类名里带 selector / selection（UD、antd、Element 都是）
  const SELECTOR = /(^|[-_])(selector|selection)([-_]|$)/;
  const inSelector = (el) => {
    for (let p = el, i = 0; p && p !== document.body && i < 8; p = p.parentElement, i++) if (tokens(p).some((x) => SELECTOR.test(x))) return true;
    return false;
  };
  const pick = (el) => {
    const tag = el.tagName.toLowerCase();
    if (navLike(el) || inSelector(el)) return false;
    if (ROLES.includes(el.getAttribute('role') || '')) return true;
    if (tokens(el).some(CLS)) return true;
    if (tag === 'li') {
      const list = el.closest ? el.closest('ul, ol') : null;
      const tag2 = list ? tokens(list).join(' ') + ' ' + (list.getAttribute('role') || '') : '';
      return !!list && (LIST.test(tag2) || floating(el));
    }
    if (tag === 'div' || tag === 'span' || tag === 'a') {
      const p = el.parentElement;
      const cls = stableCls(el);
      if (!p || !cls || !absolute(el)) return false;
      const pc = tokens(p).join(' ');
      if (!RESULTS.test(pc)) return false;
      const same = Array.from(p.children).filter((x) => x.tagName === el.tagName && stableCls(x) === cls).length;
      return same >= (RESULTS_STRONG.test(pc) ? 1 : 2);
    }
    return false;
  };
  const cands = [];
  for (const el of Array.from(document.querySelectorAll('[role], li, div, span, a'))) {
    if (!pick(el)) continue;
    if (el.querySelector && el.querySelector('input, select, textarea')) continue;
    // 选项里套着选项（li 里一个 role=option 的 div）只要里面那层
    if (cands.length && cands[cands.length - 1].contains(el)) cands.pop();
    cands.push(el);
  }
  const cols = [];
  const out = [];
  let seq = 0;
  for (const el of cands) {
    if (out.length >= LIMIT) break;
    if (!shown(el)) continue;
    const title = clean(el.getAttribute('title'));
    const text = (title && title.length <= 60 ? title : clean(el.innerText || el.textContent)).slice(0, 60);
    if (!text) continue;
    const t = tokens(el);
    // 一列是选项的父元素；树形选择每个节点各包一层，整棵树才是一列（不然每个城市各算一列，被当成级联）
    let col = el.parentElement;
    if (el.parentElement && el.parentElement.closest && el.parentElement.closest('[class*="tree__node"], [class*="tree-treenode"]')) {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (p.getAttribute('role') === 'tree' || tokens(p).some((x) => /(^|[-_])tree(__list|-list)?$/.test(x))) { col = p; break; }
      }
    }
    let ci = cols.indexOf(col);
    if (ci < 0) { cols.push(col); ci = cols.length - 1; }
    // 已经挂着 @k 的（role=option 也在可点元素里）沿用它，不改写 —— 改写了，模型手里那个 @k 就指不到东西了
    const had = el.getAttribute('data-cv-ref');
    const ref = had && /^@[ek]/.test(had) ? had : '@o' + (++seq);
    if (ref !== had) el.setAttribute('data-cv-ref', ref);
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0 };
    const item = { ref, text, col: ci, x: Math.round(r.left) };
    // 树形选择（字节的「期望工作地点」）：字是节点里的一块，勾没勾、能不能选写在节点和它的勾选框上
    const node = el.parentElement && el.parentElement.closest ? el.parentElement.closest('[class*="tree__node"], [class*="tree-treenode"]') : null;
    const box = node && node.querySelector ? node.querySelector('input[type=checkbox]') : null;
    const nt = node ? tokens(node) : [];
    if (el.getAttribute('aria-selected') === 'true' || t.some((x) => /selected$|-checked$/.test(x) || x === 'is-selected' || x === 'selected')
      || (box && box.checked) || nt.some((x) => /-checked$|-selected$/.test(x))) item.sel = true;
    if (el.getAttribute('aria-disabled') === 'true' || t.some((x) => /disabled/.test(x)) || (box && box.disabled) || nt.some((x) => /disabled/.test(x))) item.off = true;
    // 比「点开前后」用：不算状态类（高亮、选中、悬停会变，元素还是那一个）
    const stable = t.filter((x) => !/(active|current|selected|checked|hover|focus|highlight|expand|open)/i.test(x) && !/^is-/.test(x));
    item.sig = el.tagName.toLowerCase() + '|' + stable.slice(0, 3).join('.') + '|' + text;
    out.push(item);
  }
  // 列按横坐标排：级联的下一列在右边
  const xs = cols.map((c) => (c && c.getBoundingClientRect ? c.getBoundingClientRect().left : 0));
  const order = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
  for (const it of out) it.col = order.indexOf(it.col);
  const a = document.activeElement;
  const typing = !!a && ((a.tagName || '').toLowerCase() === 'input' || (a.tagName || '').toLowerCase() === 'textarea') && !a.readOnly
    && !['checkbox', 'radio', 'file', 'button', 'submit'].includes(String(a.getAttribute('type') || '').toLowerCase());
  return { options: out, typing };
})()`;
}

/**
 * 日期面板：格子（年 / 月 / 日）各属哪年哪月、能不能选，加上翻页钮和切到「选年 / 选月」的那颗。给它们挂 `@o`。
 *
 * 格子是哪一天：先看 `title`（antd、arco 都写着 2024-09 这样的完整日期），没有再看所在面板的抬头
 * （「2026 年」「10 月」）—— 抬头是格子所在表格外面、往上最近一层里的字。范围选择器并排两块面板，各看各的抬头。
 * 不在本月的格子（上月、下月露出来的那几天）标出来：点了它面板会翻页，日期就错一个月
 */
export const DATE_PANEL_JS = `(() => {
  ${HELPERS}
  for (const old of Array.from(document.querySelectorAll('[data-cv-ref^="@o"]'))) old.removeAttribute('data-cv-ref');
  const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
  const EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const monthOf = (s) => {
    let m = /^(\\d{1,2})\\s*月$/.exec(s); if (m) return +m[1];
    m = /^([一二三四五六七八九十]{1,3})月$/.exec(s); if (m) { const i = CN.indexOf(m[1]); return i >= 0 ? i + 1 : null; }
    const e = EN.indexOf(s.slice(0, 3).toLowerCase()); return e >= 0 && /^[a-z]{3,9}\\.?$/i.test(s) ? e + 1 : null;
  };
  // 表格外面、往上最近一层里的字：面板抬头
  const headOf = (table) => {
    for (let p = table.parentElement, i = 0; p && i < 5; p = p.parentElement, i++) {
      let s = '';
      const take = (n) => {
        for (const c of Array.from(n.childNodes)) {
          if (c.nodeType === 3) s += ' ' + c.nodeValue;
          else if (c.nodeType === 1 && c !== table && !c.contains(table) && c.tagName.toLowerCase() !== 'table') s += ' ' + (c.innerText || c.textContent || '');
          else if (c.nodeType === 1 && c.contains(table) && c !== table) take(c);
        }
      };
      take(p);
      s = clean(s);
      const y = /(\\d{4})\\s*年/.exec(s) || /(?:^|\\D)(\\d{4})(?:\\D|$)/.exec(s);
      if (y) {
        const m = /(\\d{1,2})\\s*月/.exec(s.replace(/\\d{4}\\s*年/, ''));
        let mm = m ? +m[1] : null;
        if (!mm) { const w = s.split(' ').map((x) => monthOf(x)).find((x) => x); if (w) mm = w; }
        const decade = /(\\d{4})\\s*[-–~至]\\s*(\\d{4})/.exec(s);
        return { y: +y[1], m: mm, decade: !!decade };
      }
    }
    return null;
  };
  const cells = [];
  const tables = [];
  // 格子：表格的 td、role=gridcell，或者用 div 画的日历里类名以 …cell 结尾的那一层（UD 的 ud__picker__cell、
  // ud__picker-month-panel-cell；arco 的 arco-picker-cell）。里面那几层（cell__inner、cell__range）不算
  const CELL = (t) => /(picker|calendar|date)[\\w-]*cell$/i.test(t) && !/(inner|range|before|after|space|content|wrapper)$/i.test(t);
  const BODY = /(panel-body|picker-body|calendar-body|body-content|picker-content|calendar-content|date-panel|month-panel|year-panel)/;
  const bodyOf = (el) => {
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < 5; p = p.parentElement, i++) {
      if (BODY.test(tokens(p).join(' '))) return p;
    }
    return el.parentElement && el.parentElement.parentElement;
  };
  const cellEls = Array.from(document.querySelectorAll('td, [role=gridcell]'));
  for (const el of Array.from(document.querySelectorAll('div, span, li'))) if (tokens(el).some(CELL) && !el.closest('table, [role=grid]')) cellEls.push(el);
  for (const el of cellEls) {
    if (!shown(el)) continue;
    const text = clean(el.innerText || el.textContent);
    const title = clean(el.getAttribute('title'));
    let kind = null, y = null, m = null, d = null;
    let mt;
    if ((mt = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(title))) { kind = 'day'; y = +mt[1]; m = +mt[2]; d = +mt[3]; }
    else if ((mt = /^(\\d{4})-(\\d{2})$/.exec(title))) { kind = 'month'; y = +mt[1]; m = +mt[2]; }
    else if ((mt = /^(\\d{4})$/.exec(title))) { kind = 'year'; y = +mt[1]; }
    else if (/^\\d{4}\\s*-\\s*\\d{4}$/.test(title) || /^\\d{4}\\s*-\\s*\\d{4}$/.test(text)) continue;
    else if ((mt = /^(\\d{4})\\s*年?$/.exec(text))) { kind = 'year'; y = +mt[1]; }
    else if (monthOf(text)) { kind = 'month'; m = monthOf(text); }
    else if ((mt = /^(\\d{1,2})$/.exec(text))) { kind = 'day'; d = +mt[1]; }
    else continue;
    const table = (el.closest ? el.closest('table, [role=grid]') : null) || (tokens(el).some(CELL) ? bodyOf(el) : null);
    if (!table) continue;
    let ti = tables.indexOf(table);
    if (ti < 0) { tables.push(table); ti = tables.length - 1; }
    cells.push({ el, kind, y, m, d, ti, t: tokens(el) });
  }
  const heads = tables.map((t) => headOf(t));
  const inViewUsed = tables.map((_, i) => cells.some((c) => c.ti === i && c.t.some((x) => /in-view$/.test(x))));
  const out = [];
  let n = 0;
  const mark = (el) => {
    const had = el.getAttribute('data-cv-ref');
    if (had && /^@[ek]/.test(had)) return had;
    const ref = '@o' + (++n); el.setAttribute('data-cv-ref', ref); return ref;
  };
  for (const c of cells) {
    const h = heads[c.ti];
    if (c.y == null && h) c.y = h.y;
    if (c.kind === 'day' && c.m == null && h) c.m = h.m;
    const off = c.el.getAttribute('aria-disabled') === 'true' || c.t.some((x) => /disabled/.test(x));
    const other = inViewUsed[c.ti] ? !c.t.some((x) => /in-view$/.test(x))
      : c.t.some((x) => /(prev|next|other|outside|additional|not-current|last-month|next-month)/.test(x));
    const sel = c.el.getAttribute('aria-selected') === 'true' || c.t.some((x) => /selected$|-current$|is-active|range-start$|range-end$/.test(x) && !/today/.test(x));
    const item = { ref: mark(c.el), kind: c.kind, panel: c.ti };
    if (c.y != null) item.y = c.y;
    if (c.m != null) item.m = c.m;
    if (c.d != null) item.d = c.d;
    if (off) item.off = true;
    if (other) item.other = true;
    if (sel) item.sel = true;
    out.push(item);
  }
  // 翻页钮和抬头里那两颗（点了切到选年 / 选月）：只在装着格子的面板里找
  const nav = [];
  const roots = [];
  // 往上找第一层「表格外面有按钮」的：格子里自己也套着 span（Element 的日期格子），按「有 span」找会停在表格那一层，
  // 抬头上的翻页钮就漏了（2026-10-05 对着 Element Plus 的单月面板）
  for (const t of tables) {
    let p = t.parentElement;
    for (let i = 0; p && i < 5; i++, p = p.parentElement) {
      if (Array.from(p.querySelectorAll('button, [role=button]')).some((b) => !t.contains(b))) { if (!roots.includes(p)) roots.push(p); break; }
    }
  }
  const seen = new Set();
  for (const root of roots) {
    for (const el of Array.from(root.querySelectorAll('button, [role=button], a, span, div'))) {
      if (seen.has(el) || el.closest('table, [role=grid]') || !shown(el)) continue;
      const tag = el.tagName.toLowerCase();
      const st = style(el);
      if (!['button', 'a'].includes(tag) && el.getAttribute('role') !== 'button' && !(st && st.cursor === 'pointer')) continue;
      if (el.parentElement && el.parentElement.closest && seen.has(el.parentElement.closest('button, [role=button], a'))) continue;
      const hint = (tokens(el).join(' ') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')).toLowerCase();
      const text = clean(el.innerText || el.textContent);
      let kind = null;
      if (/super-prev|d-arrow-left|prev-year|double-left|前一年|上一年|上一个?十年|arrow-double-left|fast-backward/.test(hint) || text === '«') kind = 'superPrev';
      else if (/super-next|d-arrow-right|next-year|double-right|后一年|下一年|下一个?十年|arrow-double-right|fast-forward/.test(hint) || text === '»') kind = 'superNext';
      else if (/(^|[-_ ])prev|arrow-left|上个月|上一月|chevron-left/.test(hint) || text === '‹' || text === '<') kind = 'prev';
      else if (/(^|[-_ ])next|arrow-right|下个月|下一月|chevron-right/.test(hint) || text === '›' || text === '>') kind = 'next';
      else if (/^\\d{4}\\s*年?$/.test(text) && text.length <= 6) kind = 'year';
      else if (monthOf(text) && text.length <= 4) kind = 'month';
      else if (/^\\d{4}\\s*[-–~]\\s*\\d{4}$/.test(text)) kind = 'decade';
      if (!kind) continue;
      seen.add(el);
      const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0 };
      nav.push({ ref: mark(el), kind, x: Math.round(r.left), text: text.slice(0, 12) });
    }
  }
  return { cells: out, nav, heads };
})()`;

/**
 * 往此刻有焦点的输入框里写字：下拉框点开之后的那个搜索框（它在点开之前常常还不存在，没有 `@e`）。
 * 只写文字框；返回读回值
 */
export function TYPE_FOCUSED_JS(value: string): string {
  return `(() => {
  const v = ${J(value)};
  const el = document.activeElement;
  if (!el) return { ok: false, error: '没有获得焦点的输入框' };
  const tag = (el.tagName || '').toLowerCase();
  const type = String(el.getAttribute('type') || 'text').toLowerCase();
  if ((tag !== 'input' && tag !== 'textarea') || el.readOnly || el.disabled || ['checkbox', 'radio', 'file', 'button', 'submit', 'image', 'reset', 'hidden'].includes(type)) {
    return { ok: false, error: '获得焦点的不是能写字的框' };
  }
  const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  // 同 FILL_JS：只听按键才去查的搜索框，补一对普通字符键（不发回车）
  const k = v.slice(-1);
  if (k && k.trim()) { el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: k })); el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: k })); }
  return { ok: true, value: el.value };
})()`;
}

/**
 * 关掉开着的弹层：给有焦点的元素派一个 Escape。Escape 只会收起东西，不会提交 ——
 * 回车会（有的表单在输入框上听回车就提交），所以这里没有、别处也别加
 */
export const ESCAPE_JS = `(() => {
  const el = document.activeElement || document.body;
  const ev = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
  el.dispatchEvent(new KeyboardEvent('keydown', ev));
  el.dispatchEvent(new KeyboardEvent('keyup', ev));
  return { ok: true };
})()`;

/**
 * 一个编号此刻显示着什么：输入框的值、下拉框外壳上选中的字、勾选框勾没勾。核对填没填上看它
 */
export function READ_REFS_JS(refs: string[]): string {
  const ok = refs.filter((r) => /^@[ek]\d{1,5}$/.test(r));
  return `(() => {
  ${HELPERS}
  const out = {};
  for (const ref of ${J(ok)}) {
    const el = document.querySelector('[data-cv-ref="' + ref + '"]');
    if (!el) { out[ref] = null; continue; }
    const tag = el.tagName.toLowerCase();
    const type = String(el.getAttribute('type') || '').toLowerCase();
    if (tag === 'select') { const o = el.options[el.selectedIndex]; out[ref] = { value: o && o.value !== '' ? clean(o.text) : '' }; continue; }
    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) { out[ref] = { value: el.checked ? 'on' : '', checked: !!el.checked }; continue; }
    if (tag === 'input' && type === 'file') { out[ref] = { value: el.files && el.files.length ? el.files[0].name : '' }; continue; }
    if (tag === 'input' || tag === 'textarea') {
      // 组件库的搜索下拉框：选中的字不在输入框里，在它旁边（Element 的可搜索下拉框，选完输入框是空的）。
      // 带上往上三层之内、一个表单项大小的那一层显示的字
      let around = '';
      for (let p = el.parentElement, i = 0; p && i < 3 && !around; p = p.parentElement, i++) {
        const b = p.getBoundingClientRect ? p.getBoundingClientRect() : { width: 0, height: 0 };
        if (b.width > 720 || b.height > 90) break;
        around = clean(p.innerText || '').slice(0, 120);
      }
      out[ref] = { value: el.value || '', around };
      continue;
    }
    // 可点元素：勾选状态 + 显示的字（下拉框外壳上选中的那项、多选的标签）
    const t = tokens(el);
    const box = el.querySelector ? el.querySelector('input[type=checkbox], input[type=radio]') : null;
    const checked = el.getAttribute('aria-checked') === 'true' || (box ? !!box.checked : t.some((x) => /-checked$/.test(x) || x === 'is-checked'));
    const inner = el.querySelectorAll ? Array.from(el.querySelectorAll('input')).find((x) => !['checkbox', 'radio'].includes(String(x.getAttribute('type') || '').toLowerCase())) : null;
    // 显示的字只取 innerText：藏着的下拉选项连成的那串字里有你要的那一项，拿它核对等于没核对
    const shown = el.innerText;
    out[ref] = { value: clean(typeof shown === 'string' ? shown : el.textContent).slice(0, 200), checked, input: inner ? inner.value || '' : undefined };
  }
  return out;
})()`;
}

/**
 * 自动投递每一步先看一眼这一页是什么状态（只读）：登录页、验证页、提交之后的成功提示、表单报的错、开着的对话框。
 * 成功和报错由 core 拿「点提交之前」那一份比 —— 页面头上本来就写着「已投递 3 个」的不算
 */
export const APPLY_STATE_JS = `(() => {
  ${HELPERS}
  const shorts = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    if (shorts.length >= 600) break;
    if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue;
    if (el.children && el.children.length) continue;
    const t = clean(el.innerText || el.textContent);
    if (!t || t.length > 60 || !shown(el)) continue;
    shorts.push(t);
  }
  // 不认光秃秃的「验证码」：登录页上的「获取验证码」「验证码登录」是短信验证码，那是登录，不是风控
  // （2026-10-05 真跑：字节的登录页被当成了验证页，整轮停在「出现了验证」）
  const CAPTCHA = /图形验证码|请输入图中|点击图中|依次点击|拼图|安全验证|滑块|拖动|人机验证|请完成验证|向右滑动|captcha|verify you are human/i;
  const LOGIN = /扫码登录|微信登录|QQ登录|账号登录|密码登录|手机号登录|手机号码登录|邮箱登录|验证码登录|短信登录|获取验证码|^登录$/i;
  const SUCCESS = /投递成功|提交成功|申请成功|报名成功|成功投递|简历已投递|已投递|已提交|感谢(您|你)?的?(投递|申请)|application (has been )?(submitted|received)|thank you for (applying|your application)/i;
  const ERR = '[role=alert], [class*="error"], [class*="invalid"], [class*="explain"], [class*="warning"], [class*="message-notice"], [class*="el-message"], [class*="toast"]';
  const errors = [];
  for (const el of Array.from(document.querySelectorAll(ERR))) {
    if (!shown(el)) continue;
    const t = clean(el.innerText || el.textContent);
    if (t && t.length <= 80 && !errors.includes(t)) errors.push(t);
    if (errors.length >= 8) break;
  }
  const dlgs = Array.from(document.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal=true], [class*="modal"], [class*="dialog"], [class*="message-box"]'))
    .filter((el) => shown(el) && clean(el.innerText || el.textContent));
  const dialog = dlgs.length ? clean(dlgs[dlgs.length - 1].innerText || dlgs[dlgs.length - 1].textContent).slice(0, 200) : '';
  const password = Array.from(document.querySelectorAll('input[type=password]')).some(shown);
  return {
    url: location.href, title: document.title, password,
    captcha: shorts.some((t) => CAPTCHA.test(t)),
    loginWall: password || shorts.filter((t) => LOGIN.test(t)).length >= 2,
    success: shorts.filter((t) => SUCCESS.test(t)).slice(0, 4),
    errors, dialog,
  };
})()`;

/**
 * 开发者排查用（只在 ASSIT_FORM_DEBUG 时调）：下拉框展开后认不出选项、日期框认不出面板的那一刻，浮层里画着什么 ——
 * 每个浮着的块（绝对 / 固定定位、有一定大小）往下几层的标签、类名、角色和它自己的字。认法写错了，对着它改，不猜
 * （2026-10-05 飞书招聘、字节的申请表：下拉都「没有出现选项」、日期都「没有出现日期面板」）
 */
export const POPUP_PROBE_JS = `(() => {
  ${HELPERS}
  const floatOf = (el) => {
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const st = style(p);
      if (st && (st.position === 'absolute' || st.position === 'fixed')) return p;
    }
    return null;
  };
  const roots = new Set();
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    if (roots.size > 200) break;
    if (!shown(el)) continue;
    const f = floatOf(el);
    if (!f) continue;
    const r = f.getBoundingClientRect();
    if (r.width >= 40 && r.height >= 30) roots.add(f);
  }
  const all = Array.from(roots);
  // 下拉框外壳里的搜索框也是绝对定位的：一张表十几个，不跳过的话真正的弹层排不进前十个
  const tops = all.filter((x) => !all.some((o) => o !== x && o.contains(x)))
    .filter((x) => !(x.querySelector('input') && x.getBoundingClientRect().height < 60));
  const out = [];
  for (const root of tops.slice(0, 10)) {
    const lines = [];
    const walk = (el, depth) => {
      if (lines.length >= 160 || depth > 16 || !shown(el)) return;
      const cls = tokens(el).slice(0, 3).join('.');
      const own = clean(Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(' ')).slice(0, 30);
      const role = el.getAttribute('role');
      lines.push('  '.repeat(depth) + el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (role ? '[role=' + role + ']' : '') + (own ? ' "' + own + '"' : ''));
      for (const c of Array.from(el.children)) walk(c, depth + 1);
    };
    walk(root, 0);
    out.push(lines.join('\\n'));
  }
  // 上一回认成选项的（@o）各是什么、挂在谁底下：认错了的时候看这一段
  const desc = (el) => el ? el.tagName.toLowerCase() + '.' + tokens(el).slice(0, 3).join('.') : '';
  out.push('认成选项的：\\n' + Array.from(document.querySelectorAll('[data-cv-ref^="@o"]')).slice(0, 40)
    .map((el) => el.getAttribute('data-cv-ref') + ' ' + desc(el) + ' "' + clean(el.innerText || '').slice(0, 20) + '" ← ' + desc(el.parentElement) + ' ← ' + desc(el.parentElement && el.parentElement.parentElement)).join('\\n'));
  const a = document.activeElement;
  return { active: a ? a.tagName.toLowerCase() + '.' + tokens(a).slice(0, 3).join('.') + (typeof a.value === 'string' ? ' 值「' + a.value.slice(0, 30) + '」' : '') : '', roots: out };
})()`;
