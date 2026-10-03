import type { BridgeCapabilities } from '../collectors/bridge/types.js';

/**
 * 内置浏览器那几项外壳能力的数据形状（HostProtocol 的 `host:web-*`）。
 *
 * 放在 core 而不是外壳：它们描述的是「core 向任何一个外壳要什么」——
 * macOS 用 WKWebView 实现，将来 Windows 用 WebView2 实现同样这几条。
 */

export interface WebCapabilities extends BridgeCapabilities {
  /**
   * 能不能旁听页面自己的网络响应。
   *
   * macOS 的 WebKit 没有这条通道（WKWebView 不给网络层的回调），报 false ——
   * 于是采集走「读渲染结果」。Windows 的 WebView2 有 CDP，那边会报 true
   */
  netListen: boolean;
  /** 人看的引擎名，比如「WebKit 621.1」 */
  engine: string;
  /** 外壳实现了哪几条 `host:web-*`。自检拿它数「能力 6 项」 */
  channels: string[];
}

/** 交给页面文件框的那一份字节 */
export interface WebUploadFile {
  name: string;
  mime: string;
  base64: string;
}

/** 文件框读回来的结果。上传成功的断言是这个读回值，不是「调用没抛」 */
export interface WebUploadReadBack {
  ok: boolean;
  name?: string;
  size?: number;
  error?: string;
}
