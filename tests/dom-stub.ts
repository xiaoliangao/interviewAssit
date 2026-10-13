import vm from 'node:vm';

/**
 * 手写的 DOM 桩：只够跑 core 里那几段页面脚本（web/scripts.ts、BOSS 的读页面脚本）。
 *
 * 不引 jsdom：那是几十 MB 的依赖，而这里要的只是「解析一张自己写的合成页、
 * 按选择器找节点、表单控件有 value / options / files、事件会冒泡」。
 * 桩做不到的事（网络、真的排版）脚本本来也不该依赖 —— 依赖了就是写错了。
 *
 * 点击要的那一点布局是写在页面里的（2026-10-04）：`data-rect="x,y,宽,高"` 给元素一个视口里的方框，
 * `style="cursor:pointer"` 给计算样式（cursor 会继承）。`elementFromPoint` 只认写了方框的元素，取最里面那个 ——
 * 卡片里压一颗按钮，就是给按钮也写一个方框。没写方框的元素当作 100×20、在左上角，看得见但点不到。
 *
 * 跑完的返回值过一遍 JSON：外壳交回 sidecar 的就是 JSON，桩里也只认这个。
 */

type Listener = (e: StubEvent) => void;

export class StubEvent {
  target: StubElement | null = null;
  readonly bubbles: boolean;
  /** 键盘事件的键名（KeyboardEvent 也用这个类） */
  readonly key?: string;
  constructor(readonly type: string, init?: { bubbles?: boolean; key?: string }) {
    this.bubbles = Boolean(init?.bubbles);
    if (init?.key !== undefined) this.key = init.key;
  }
}

export class StubFile {
  readonly size: number;
  readonly type: string;
  constructor(parts: ArrayLike<unknown>[], readonly name: string, opts?: { type?: string }) {
    this.type = opts?.type ?? '';
    this.size = parts.reduce<number>((n, p) => n + ((p as { length?: number }).length ?? 0), 0);
  }
}

export class StubDataTransfer {
  readonly files: StubFile[] = [];
  readonly items = { add: (f: StubFile): void => void this.files.push(f) };
}

class StubNode {
  parentNode: StubElement | null = null;
  childNodes: StubNode[] = [];
  nodeType = 0;
  get nodeValue(): string | null { return null; }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join(''); }
}

class StubText extends StubNode {
  constructor(readonly data: string) { super(); this.nodeType = 3; }
  override get nodeValue(): string { return this.data; }
  override get textContent(): string { return this.data; }
}

const BLOCK = new Set(['p', 'div', 'li', 'ul', 'ol', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'dd', 'dt', 'body', 'form', 'label']);

export class StubElement extends StubNode {
  readonly attrs = new Map<string, string>();
  readonly fired: string[] = [];
  private listeners: { type: string; fn: Listener }[] = [];
  constructor(readonly localName: string) { super(); this.nodeType = 1; }

  get tagName(): string { return this.localName.toUpperCase(); }
  /** 可编辑区（contenteditable）写字就是换掉里面的字：BOSS 聊天页的输入框可能是这一种 */
  override get textContent(): string { return super.textContent; }
  set textContent(x: string) {
    const t = new StubText(String(x));
    t.parentNode = this;
    this.childNodes = [t];
  }
  getAttribute(k: string): string | null { return this.attrs.get(k.toLowerCase()) ?? null; }
  setAttribute(k: string, v: string): void { this.attrs.set(k.toLowerCase(), String(v)); }
  removeAttribute(k: string): void { this.attrs.delete(k.toLowerCase()); }
  hasAttribute(k: string): boolean { return this.attrs.has(k.toLowerCase()); }
  getAttributeNames(): string[] { return [...this.attrs.keys()]; }
  get id(): string { return this.getAttribute('id') ?? ''; }
  get className(): string { return this.getAttribute('class') ?? ''; }
  get classList(): { contains: (c: string) => boolean } {
    const set = new Set(this.className.split(/\s+/).filter(Boolean));
    return { contains: (c) => set.has(c) };
  }
  get children(): StubElement[] { return this.childNodes.filter((c): c is StubElement => c instanceof StubElement); }
  get parentElement(): StubElement | null { return this.parentNode; }
  get previousElementSibling(): StubElement | null {
    const sib = this.parentNode?.children ?? [];
    const i = sib.indexOf(this);
    return i > 0 ? sib[i - 1]! : null;
  }
  /** 近似浏览器的 innerText：源码里的空白折成一个空格，块级元素前后断行 */
  get innerText(): string {
    const walk = (n: StubNode): string => {
      if (n instanceof StubText) return n.data.replace(/\s+/g, ' ');
      if (!(n instanceof StubElement) || n.localName === 'script' || n.localName === 'style') return '';
      // 浏览器的 innerText 不含 display:none 的子孙（textContent 含）—— 组件库把下拉选项藏在外壳肚子里，差别就在这
      if (n !== this && n.styleOf('display') === 'none') return '';
      if (n.localName === 'br') return '\n';
      const inner = n.childNodes.map(walk).join('');
      return BLOCK.has(n.localName) ? `\n${inner}\n` : inner;
    };
    return walk(this).replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
  }
  descendants(): StubElement[] {
    const out: StubElement[] = [];
    const walk = (e: StubElement): void => { for (const c of e.children) { out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  matches(sel: string): boolean { return parseSelectorList(sel).some((s) => matchComplex(this, s)); }
  querySelectorAll(sel: string): StubElement[] {
    const list = parseSelectorList(sel);
    return this.descendants().filter((e) => list.some((s) => matchComplex(e, s)));
  }
  querySelector(sel: string): StubElement | null { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel: string): StubElement | null {
    for (let e: StubElement | null = this; e; e = e.parentNode) if (e.matches(sel)) return e;
    return null;
  }
  /** 自己或哪一层祖先 display:none：浏览器里这样的元素没有盒子 */
  get hiddenByLayout(): boolean {
    for (let e: StubElement | null = this; e; e = e.parentNode) if (e.styleOf('display') === 'none') return true;
    return false;
  }
  /** 换掉里面的字（测试里模拟组件把选中的那项写回外壳） */
  setText(s: string): void {
    const t = new StubText(s);
    t.parentNode = this;
    this.childNodes = [t];
  }
  get hidden(): boolean { return this.hasAttribute('hidden'); }
  /** 自己滚的容器：data-sh / data-ch 给内容高和可见高，scrollBy 记下每次推了多少 */
  readonly scrolled: number[] = [];
  get scrollHeight(): number { return Number(this.getAttribute('data-sh') ?? 0); }
  get clientHeight(): number { return Number(this.getAttribute('data-ch') ?? 0); }
  scrollBy(_x: number, y: number): void { this.scrolled.push(y); }
  /** 写了 data-rect 的元素才有真的方框 */
  get rect(): { left: number; top: number; width: number; height: number } | null {
    const r = (this.getAttribute('data-rect') ?? '').split(',').map(Number);
    return r.length === 4 && r.every((n) => Number.isFinite(n)) ? { left: r[0]!, top: r[1]!, width: r[2]!, height: r[3]! } : null;
  }
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    const r = this.hiddenByLayout ? { left: 0, top: 0, width: 0, height: 0 } : this.rect ?? { left: 0, top: 0, width: 100, height: 20 };
    return { ...r, right: r.left + r.width, bottom: r.top + r.height };
  }
  contains(o: StubElement | null): boolean {
    for (let e = o; e; e = e.parentNode) if (e === this) return true;
    return false;
  }
  scrollIntoView(): void { /* 桩里不滚：方框是写死的 */ }
  /** 行内 style 里的一项；cursor 会继承 */
  styleOf(k: string): string {
    const m = (this.getAttribute('style') ?? '').match(new RegExp(`(?:^|;)\\s*${k}\\s*:\\s*([^;]+)`));
    if (m) return m[1]!.trim();
    return k === 'cursor' && this.parentNode ? this.parentNode.styleOf(k) : '';
  }
  get disabled(): boolean { return this.hasAttribute('disabled'); }
  get readOnly(): boolean { return this.hasAttribute('readonly'); }
  get required(): boolean { return this.hasAttribute('required'); }
  addEventListener(type: string, fn: Listener): void { this.listeners.push({ type, fn }); }
  dispatchEvent(e: StubEvent): boolean {
    e.target = this;
    for (let n: StubElement | null = this; n; n = e.bubbles ? n.parentNode : null) {
      n.fired.push(`${e.type}:${this.getAttribute('name') ?? this.localName}${e.key !== undefined ? `:${e.key}` : ''}`);
      for (const l of n.listeners) if (l.type === e.type) l.fn(e);
    }
    return true;
  }
}

export class HTMLInputElement extends StubElement {
  private v: string | null = null;
  private f: StubFile[] = [];
  get value(): string { return this.v ?? this.getAttribute('value') ?? ''; }
  set value(x: string) { this.v = String(x); }
  get type(): string { return (this.getAttribute('type') ?? 'text').toLowerCase(); }
  get checked(): boolean { return this.hasAttribute('checked'); }
  get files(): StubFile[] { return this.f; }
  set files(x: StubFile[]) { this.f = Array.from(x); }
}

export class HTMLTextAreaElement extends StubElement {
  private v: string | null = null;
  get value(): string { return this.v ?? this.textContent; }
  set value(x: string) { this.v = String(x); }
}

export class HTMLOptionElement extends StubElement {
  get text(): string { return this.textContent; }
  get value(): string { return this.getAttribute('value') ?? this.text; }
}

export class HTMLSelectElement extends StubElement {
  private sel: number | null = null;
  get options(): HTMLOptionElement[] {
    return this.descendants().filter((e): e is HTMLOptionElement => e instanceof HTMLOptionElement);
  }
  get selectedIndex(): number {
    if (this.sel !== null) return this.sel;
    const i = this.options.findIndex((o) => o.hasAttribute('selected'));
    return i >= 0 ? i : (this.options.length ? 0 : -1);
  }
  set selectedIndex(i: number) { this.sel = i; }
  get value(): string { return this.options[this.selectedIndex]?.value ?? ''; }
  set value(x: string) { this.sel = this.options.findIndex((o) => o.value === x); }
}

// ── 选择器：标签 / .类 / #id / [属性 op 值]，后代与子代组合，逗号并列 ─────────

interface Compound { tag?: string; ids: string[]; classes: string[]; attrs: { k: string; op?: string; v?: string }[] }
type Complex = { compound: Compound; comb: ' ' | '>' }[];

function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = '', cur = '';
  for (const ch of s) {
    if (quote) { if (ch === quote) quote = ''; cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '[') depth++;
    if (ch === ']') depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

function parseCompound(s: string): Compound {
  const c: Compound = { ids: [], classes: [], attrs: [] };
  const re = /^([a-zA-Z][\w-]*|\*)|\.([\w-]+)|#([\w-]+)|\[\s*([\w-]+)\s*(?:([*^$~]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]/g;
  let m: RegExpExecArray | null;
  let at = 0;
  while ((m = re.exec(s))) {
    if (m.index !== at) throw new Error(`桩认不出的选择器：${s}`);
    at = re.lastIndex;
    if (m[1] && m[1] !== '*') c.tag = m[1].toLowerCase();
    if (m[2]) c.classes.push(m[2]);
    if (m[3]) c.ids.push(m[3]);
    if (m[4]) c.attrs.push({ k: m[4].toLowerCase(), op: m[5], v: m[6] ?? m[7] ?? m[8] });
  }
  if (at !== s.length) throw new Error(`桩认不出的选择器：${s}`);
  return c;
}

function parseSelectorList(sel: string): Complex[] {
  return splitTop(sel, ',').map((one) => {
    const parts: Complex = [];
    const tokens = one.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
    let comb: ' ' | '>' = ' ';
    for (const t of tokens) {
      if (t === '>') { comb = '>'; continue; }
      parts.push({ compound: parseCompound(t), comb });
      comb = ' ';
    }
    return parts;
  });
}

function matchCompound(e: StubElement, c: Compound): boolean {
  if (c.tag && e.localName !== c.tag) return false;
  if (c.ids.some((i) => e.id !== i)) return false;
  if (c.classes.some((k) => !e.classList.contains(k))) return false;
  return c.attrs.every(({ k, op, v }) => {
    const a = e.getAttribute(k);
    if (a === null) return false;
    if (!op) return true;
    if (op === '=') return a === v;
    if (op === '*=') return a.includes(v!);
    if (op === '^=') return a.startsWith(v!);
    if (op === '$=') return a.endsWith(v!);
    return a.split(/\s+/).includes(v!);
  });
}

function matchComplex(e: StubElement, parts: Complex, i = parts.length - 1): boolean {
  if (!matchCompound(e, parts[i]!.compound)) return false;
  if (i === 0) return true;
  if (parts[i]!.comb === '>') return !!e.parentNode && matchComplex(e.parentNode, parts, i - 1);
  for (let a = e.parentNode; a; a = a.parentNode) if (matchComplex(a, parts, i - 1)) return true;
  return false;
}

// ── 解析：只认自己写的、标签都闭合好的合成页 ────────────────────────────

const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr', 'source']);
const KINDS: Record<string, new (n: string) => StubElement> = {
  input: HTMLInputElement, textarea: HTMLTextAreaElement, select: HTMLSelectElement, option: HTMLOptionElement,
};

const decode = (s: string): string =>
  s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&');

function parseInto(root: StubElement, html: string): void {
  const stack: StubElement[] = [root];
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  const top = (): StubElement => stack[stack.length - 1]!;
  const add = (n: StubNode): void => { n.parentNode = top(); top().childNodes.push(n); };
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) { add(new StubText(decode(m[4]))); continue; }
    if (m[1]) {
      const name = m[1].toLowerCase();
      const at = stack.map((e) => e.localName).lastIndexOf(name);
      if (at > 0) stack.length = at;
      continue;
    }
    if (!m[2]) continue;
    const name = m[2].toLowerCase();
    const el = new (KINDS[name] ?? StubElement)(name);
    for (const a of (m[3] ?? '').matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      el.setAttribute(a[1]!, decode(a[2] ?? a[3] ?? a[4] ?? ''));
    }
    add(el);
    if (name === 'script' || name === 'style') {
      const end = html.toLowerCase().indexOf(`</${name}`, re.lastIndex);
      const stop = end < 0 ? html.length : end;
      el.childNodes.push(Object.assign(new StubText(html.slice(re.lastIndex, stop)), { parentNode: el }));
      re.lastIndex = html.indexOf('>', stop) + 1 || html.length;
      continue;
    }
    if (!VOID.has(name)) stack.push(el);
  }
}

export interface StubPage {
  document: StubElement & { body: StubElement; title: string; getElementById(id: string): StubElement | null };
  scrolls: number;
  /** window.scrollBy 被叫了几次 */
  windowScrollBy: number;
  /** 有焦点的元素（document.activeElement）。假外壳点到输入框时设上 */
  active: StubElement | null;
  /** 在「页面」里跑一段脚本，返回值过一遍 JSON —— 和外壳交回 sidecar 的一样 */
  run<T = unknown>(js: string): T;
  /** 按选择器取一个节点；测试里断言事件、值用 */
  $(sel: string): StubElement;
}

export function stubPage(html: string, url = 'https://example.test/'): StubPage {
  const doc = new StubElement('#document') as StubPage['document'];
  parseInto(doc, html);
  const body = doc.querySelector('body') ?? doc;
  Object.defineProperty(doc, 'body', { value: body });
  Object.defineProperty(doc, 'title', { get: () => doc.querySelector('title')?.textContent.trim() ?? '' });
  Object.defineProperty(doc, 'getElementById', { value: (id: string) => doc.querySelector(`#${id}`) });
  Object.defineProperty(body, 'scrollHeight', { value: 4000 });
  Object.defineProperty(doc, 'activeElement', { get: () => page.active ?? body });
  const page: StubPage = {
    document: doc,
    scrolls: 0,
    windowScrollBy: 0,
    active: null,
    run: (js) => {
      const r = vm.runInContext(js, ctx);
      return r === undefined ? (undefined as never) : JSON.parse(JSON.stringify(r));
    },
    $: (sel) => {
      const e = doc.querySelector(sel);
      if (!e) throw new Error(`合成页里没有 ${sel}`);
      return e;
    },
  };
  Object.defineProperty(doc, 'elementFromPoint', {
    value: (x: number, y: number) => {
      let hit: StubElement | null = null;
      for (const e of doc.descendants()) {
        const r = e.hiddenByLayout ? null : e.rect;
        if (r && x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height) hit = e;
      }
      return hit ?? body;
    },
  });
  const ctx = vm.createContext({
    document: doc,
    location: { href: url, pathname: new URL(url).pathname },
    window: { scrollTo: () => { page.scrolls += 1; }, scrollBy: () => { page.windowScrollBy += 1; }, innerWidth: 1200, innerHeight: 800 },
    getComputedStyle: (e: StubElement) => ({
      cursor: e.styleOf('cursor') || 'auto', display: e.styleOf('display') || 'block', position: e.styleOf('position') || 'static',
      overflowY: e.styleOf('overflow-y') || e.styleOf('overflow') || 'visible',
      visibility: e.styleOf('visibility') || 'visible', opacity: e.styleOf('opacity') || '1',
    }),
    HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement,
    Event: StubEvent, KeyboardEvent: StubEvent, FocusEvent: StubEvent, InputEvent: StubEvent, File: StubFile, DataTransfer: StubDataTransfer,
    atob: (s: string) => Buffer.from(s, 'base64').toString('latin1'),
  });
  return page;
}
