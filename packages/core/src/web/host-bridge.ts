import fs from 'node:fs';
import path from 'node:path';
import type {
  BridgeCapabilities,
  BridgeTab,
  BrowserBridge,
  CapturedResponse,
  ElementRef,
  OpenOptions,
} from '../collectors/bridge/types.js';
import type { HostChannel, HostParamsOf, HostResultOf } from '../protocol/index.js';
import { ClickStale, ClickVetoed, clickVeto, intentVeto, type ClickIntent } from './click.js';
import { CLICKABLES_JS, CLICK_POINT_JS, FILL_JS, SNAPSHOT_JS, UPLOAD_BODY, assertClickRef, assertPointRef, assertRef, type Clickable } from './scripts.js';
import type { WebCapabilities, WebUploadReadBack } from './types.js';

/**
 * 外壳反向调用的那个函数 —— 和 sidecar 里 `host('host:pdf', …)` 是同一个。
 * 注入进来而不是 import：core 不认识 sidecar，更不认识外壳。
 */
export type HostCall = <C extends HostChannel>(channel: C, args: HostParamsOf<C>) => Promise<HostResultOf<C>>;

export class NetListenUnsupported extends Error {
  constructor(engine: string, detail: string) {
    super(`${engine} ${detail}`);
    this.name = 'NetListenUnsupported';
  }
}

const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.txt': 'text/plain',
};

/**
 * 内置浏览器当桥（DESIGN §4.2 ⑤）。
 *
 * 浏览器嵌在 App 里：macOS 是系统 WebKit，将来 Windows 是 WebView2。这一层把
 * `BrowserBridge` 翻成外壳的七项网页能力（`host:web-*`），别的什么都不知道 ——
 * 选择器、风控判定、入库全在 core，外壳只「开页、跑一段字、交回结果」。
 *
 * 和 `AgentBrowserCliBridge` 是同一个接口的两个实现：换桥不动 matcher，也不动打分和入库。
 */
export class HostBrowserBridge implements BrowserBridge {
  readonly name = 'in-app';
  private caps: Promise<WebCapabilities> | null = null;

  /** `settleMs`：点击前滚过页面时，等页面把滚动位置定下来的那一拍 */
  constructor(private readonly host: HostCall, private readonly settleMs = 250) {}

  capabilities(): Promise<WebCapabilities> {
    // 一个外壳的能力不会在一次调用中途变。问一次就够 —— 失败了下次再问
    this.caps ??= this.host('host:web-capabilities', []).catch((e: unknown) => {
      this.caps = null;
      throw e;
    });
    return this.caps;
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      const c = await this.capabilities();
      return { ok: true, detail: `内置浏览器（${c.engine}）` };
    } catch (e) {
      return { ok: false, detail: `这个外壳没有内置浏览器：${(e as Error).message}` };
    }
  }

  tabs(): Promise<BridgeTab[]> {
    return this.host('host:web-tabs', []);
  }

  open(url: string, opts: OpenOptions = {}): Promise<BridgeTab> {
    // 默认不抢焦点：采集时把你正在看的窗口抢走，「加速我自己的浏览」就不成立了
    return this.host('host:web-open', [url, { background: opts.background !== false, timeoutMs: opts.timeoutMs }]);
  }

  close(tabId: string): Promise<void> {
    return this.host('host:web-close', [tabId]);
  }

  exec(tabId: string, js: string): Promise<unknown> {
    return this.host('host:web-eval', [tabId, js]);
  }

  // ── 旁听：能力探测，不假装 ────────────────────────────────────────────
  //
  // WebKit 没有旁听通道。内核看到 `netListen: false` 会改走读页面模式，
  // 根本不会调到这三条；调到了就是有人绕过了能力探测，要说清楚而不是返回空数组 ——
  // 空数组会被当成「这一页没有岗位」。

  private async noCapture(): Promise<never> {
    const c = await this.capabilities();
    throw new NetListenUnsupported(
      c.engine,
      c.netListen
        ? '报了能旁听，但这座桥的旁听通道还没接（留给 Windows 的 WebView2，走 CDP）。'
        : '没有旁听网络的通道。这座桥读的是渲染结果 —— 内核应该先问 capabilities()，改走读页面模式。',
    );
  }

  startCapture(): Promise<void> {
    return this.noCapture();
  }

  capturedResponses(): Promise<CapturedResponse[]> {
    return this.noCapture();
  }

  stopCapture(): Promise<void> {
    return this.noCapture();
  }

  // ── 表单 ──────────────────────────────────────────────────────────────

  async snapshot(tabId: string, limit = 300): Promise<ElementRef[]> {
    const r = await this.exec(tabId, SNAPSHOT_JS(limit));
    if (!Array.isArray(r)) {
      throw new Error(`snapshot 返回的不是列表：${JSON.stringify(r).slice(0, 120)}`);
    }
    return r.filter((e): e is ElementRef => !!e && typeof (e as ElementRef).ref === 'string');
  }

  async fill(tabId: string, ref: string, value: string): Promise<void> {
    const r = (await this.exec(tabId, FILL_JS(ref, value))) as { ok?: boolean; value?: string; error?: string } | null;
    if (!r?.ok) throw new Error(`没写进 ${ref}：${r?.error ?? '页面没有回话'}`);
    // 写成功看读回值。受控组件可能当场把值改掉（格式化、截断、拒收），
    // 那时「调用没抛」和「值进去了」是两回事
    // 只差分隔符的算收下了：手机号框按国家区号把「13800138000」排成「138 0013 8000」（Greenhouse），日期框把「-」换成「.」
    const bare = (s: string): string => s.replace(/[\s\-–—()（）.\/]/g, '');
    if (r.value !== value && bare(r.value ?? '') !== bare(value)) {
      throw new Error(`${ref} 写进去「${value}」，读回来是「${r.value ?? ''}」`);
    }
  }

  /** 把一个文件交给文件框，返回页面读回来的名字和大小 */
  async upload(tabId: string, ref: string, filePath: string): Promise<{ name: string; size: number }> {
    const bytes = fs.readFileSync(filePath);
    const name = path.basename(filePath);
    const mime = MIME[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
    const r = (await this.host('host:web-upload', [
      tabId, assertRef(ref), { name, mime, base64: bytes.toString('base64') }, UPLOAD_BODY,
    ])) as WebUploadReadBack | null;
    if (!r?.ok) throw new Error(`没传进 ${ref}：${r?.error ?? '页面没有回话'}`);
    if (r.name !== name || r.size !== bytes.length) {
      throw new Error(
        `${ref} 收下的不是这个文件：交过去 ${name}（${bytes.length} 字节），` +
          `读回来 ${r.name ?? '?'}（${r.size ?? '?'} 字节）`,
      );
    }
    return { name: r.name, size: r.size };
  }

  async uploadFile(tabId: string, ref: string, filePath: string): Promise<void> {
    await this.upload(tabId, ref, filePath);
  }

  // ── 点击（2026-10-04）────────────────────────────────────────────────
  //
  // 只用来浏览：点开卡片、翻页、筛选。能不能点在这里判（web/click.ts），外壳只管往坐标上点一下

  /** 页面上能点的东西。不能点的（投递、沟通、登录、提交…）不交出去 —— 模型看不见就点不了 */
  async clickables(tabId: string, limit = 80): Promise<{ url: string; title: string; items: Clickable[] }> {
    const r = (await this.exec(tabId, CLICKABLES_JS(limit))) as { url?: string; title?: string; items?: Clickable[] } | null;
    const items = (r?.items ?? []).filter((e) => e && typeof e.ref === 'string' && clickVeto(e) === null);
    return { url: String(r?.url ?? ''), title: String(r?.title ?? ''), items };
  }

  /**
   * `expect`：列出来时这个元素上的字。页面在列完之后重画过（筛选一点，列表晚一拍才换），同一个节点上可能已经是
   * 另一张卡片了 —— 字对不上就不点，抛 `ClickStale` 让调用方重列
   */
  /**
   * `form`：网申助手在点。多认两种编号 —— `@o`（弹层里的选项、日期格子）和 `@e`（点开下拉框、日期框外面那层写字的框）。
   * 别的调用方（采集助手、侧栏）只认 `@k`：它们没有理由去点表单
   */
  /**
   * `intent`：自动投递那几颗按钮（进申请表、下一步、同意、提交、确认）。不走 `clickVeto`，换成 `intentVeto`：
   * 落点处的字必须正好是这一类按钮的字。只认 `@k`
   */
  async click(tabId: string, ref: string, expect?: string, opts: { form?: boolean; intent?: ClickIntent } = {}): Promise<{ text: string; href: string }> {
    if (opts.form && !opts.intent) assertPointRef(ref);
    else assertClickRef(ref);
    type Point =
      | { ok: true; x: number; y: number; vw: number; tag: string; type?: string; toggle?: boolean; dialog?: boolean; text: string; own?: string; href: string; inner?: { tag?: string; text?: string; href?: string } }
      | { ok: false; error?: string; scrolled?: boolean }
      | null;
    // 要滚才看得见的元素：脚本先滚、不报坐标，等页面把滚动位置定下来再量（见 CLICK_POINT_JS）
    let p = (await this.exec(tabId, CLICK_POINT_JS(ref))) as Point;
    if (p && !p.ok && p.scrolled) {
      await new Promise((r) => setTimeout(r, this.settleMs));
      p = (await this.exec(tabId, CLICK_POINT_JS(ref, true))) as Point;
    }
    if (!p?.ok) throw new Error(p?.error ?? `点不了 ${ref}：页面没有回话`);
    const head = (t: string): string => t.replace(/\s+/g, '').slice(0, 16);
    if (expect !== undefined && head(p.text) !== head(expect)) throw new ClickStale(ref);
    // 列出来之后页面可能变了，落点处也可能是卡片里的另一颗按钮：点之前按此刻的字再核一遍
    const target = { tag: p.tag, type: p.type, toggle: p.toggle, dialog: p.dialog, text: p.text, own: p.own, href: p.href, inner: p.inner ?? null };
    const why = opts.intent ? intentVeto(target, opts.intent) : clickVeto(target, { field: opts.form && ref.startsWith('@e') });
    if (why) throw new ClickVetoed(why);
    const r = await this.host('host:web-click', [tabId, { x: p.x, y: p.y, vw: p.vw }]);
    if (!r?.ok) throw new Error(`没点上 ${ref}：${r?.error ?? '外壳没有回话'}`);
    return { text: p.text, href: p.href };
  }
}

/** `BrowserBridge.capabilities` 是可选的：没实现的桥（扩展桥）按能旁听算 */
export async function bridgeCapabilities(b: BrowserBridge): Promise<BridgeCapabilities> {
  return b.capabilities ? b.capabilities() : { netListen: true, engine: b.name };
}
