/**
 * 浏览器桥（DESIGN §4.2 ④）。
 *
 * 通道 B 的内核不直接说 CDP，只说这一层。原因是「怎么接管浏览器」
 * 这件事换过一次方案，还可能再换：
 *
 *   - `--remote-debugging-port`：要带 flag 重启 Chrome（关掉用户所有标签页），
 *     而新版 Chrome 已禁止对默认用户目录开远程调试 —— 桌面端不成立
 *   - MV3 扩展 + `chrome.debugger.attach`：挂到用户正在用的 Chrome 上，
 *     不重启、不换 profile、不碰凭据 ← 现在走这条
 *
 * 换桥不该动 `SiteMatcher`，更不该动打分和入库。所以边界画在这里。
 */

import type { Clickable } from '../../web/scripts.js';

export interface BridgeTab {
  tabId: string;
  url: string;
  title: string;
}

export interface CapturedResponse {
  requestId: string;
  url: string;
  status: number;
  /** 页面自己拿到的响应体。工具只读，不重放、不改写 */
  bodyText: string;
}

export interface OpenOptions {
  /** 不抢焦点。采集时把用户的窗口抢走是很恼人的 */
  background?: boolean;
  timeoutMs?: number;
}

/**
 * 页面上一个可交互元素。`ref`（`@e1`）由 `snapshot` 产出。
 *
 * 为什么用 `@e` 而不是让模型吐 CSS selector：selector 是模型猜的，
 * `@e` 是页面上真实存在的那个元素。代价是 ref 只在最近一次 snapshot 内有效，
 * 页面一变就要重抓 —— 而这恰恰是对的：页面变了还照着旧坐标点下去，
 * 是填表工具最危险的失败方式。
 */
export interface ElementRef {
  ref: string;
  tag: string;
  type?: string;
  name?: string;
  id?: string;
  label?: string;
  placeholder?: string;
  /** 元素附近的文本。中文站的字段名常常只在旁边的 div 里 */
  nearby?: string;
  required?: boolean;
  /** 只读：自绘下拉框、日期选择器外面那一层常是这样，写不进去 */
  readonly?: boolean;
  /** 页面限的字数（maxlength）。叙事字段的建议按它截 */
  maxLength?: number;
  value?: string;
  options?: string[];
}

/**
 * 桥能做什么。目前只问一件事：能不能旁听页面自己的网络响应。
 *
 * 能 → 内核走旁听（接口返回本来就是明文，免疫前端改版和字体混淆）；
 * 不能（macOS 的 WebKit 没有这条通道）→ 内核改走读渲染结果。
 */
export interface BridgeCapabilities {
  netListen: boolean;
  engine: string;
}

export interface BrowserBridge {
  readonly name: string;
  /** 桥是否可用。不可用要给出可执行的下一步，不是一句「失败」 */
  health(): Promise<{ ok: boolean; detail: string }>;
  /**
   * 能力探测。可选：没实现的桥按「能旁听」算 —— 扩展桥（agent-browser-cli）
   * 本来就是靠 `chrome.debugger` 旁听的，它的行为一字不变
   */
  capabilities?(): Promise<BridgeCapabilities>;
  tabs(): Promise<BridgeTab[]>;
  open(url: string, opts?: OpenOptions): Promise<BridgeTab>;
  /** 开始旁听。之后页面自己发的请求都会被记下来 */
  startCapture(tabId: string): Promise<void>;
  /** 取回旁听到的响应。urlFilter 用来只要岗位接口那几条 */
  capturedResponses(tabId: string, urlFilter: string): Promise<CapturedResponse[]>;
  stopCapture(tabId: string): Promise<void>;
  /** 在页面里执行 JS。滚动加载靠它 —— 但不用它发请求 */
  exec(tabId: string, js: string): Promise<unknown>;
  /** 抽出页面上可交互的元素，带 `@e` 引用 */
  snapshot(tabId: string, limit?: number): Promise<ElementRef[]>;
  /** 往一个元素里写值。不提交 */
  fill(tabId: string, ref: string, value: string): Promise<void>;
  /** 上传文件。用 DataTransfer 而不是 CDP setFileInputFiles —— 见 forms/fill.ts */
  uploadFile(tabId: string, ref: string, filePath: string): Promise<void>;
  close(tabId: string): Promise<void>;
  /**
   * 列出页面上能点的东西，带 `@k` 引用。可选：只有内置浏览器实现（扩展桥没有点击）。
   * 投递、沟通、登录这类按钮不在里面 —— 见 `web/click.ts`
   */
  clickables?(tabId: string, limit?: number): Promise<{ url: string; title: string; items: Clickable[] }>;
  /** 点一个 `@k`：真的鼠标事件。点之前按落点处的字再核一遍，不能点的抛 `ClickVetoed` */
  click?(tabId: string, ref: string, expect?: string, opts?: { form?: boolean; intent?: import('../../web/click.js').ClickIntent }): Promise<{ text: string; href: string }>;
}

export class BridgeUnavailable extends Error {
  constructor(readonly bridge: string, detail: string) {
    super(detail);
    this.name = 'BridgeUnavailable';
  }
}
