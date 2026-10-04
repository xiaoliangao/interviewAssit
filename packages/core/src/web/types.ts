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
  /** 外壳实现了哪几条 `host:web-*`。自检拿它数「能力 7 项」 */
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

/**
 * 点在哪：相对页面「看得见的那一块」（visual viewport）的坐标，和那一块有多宽，都是 CSS 像素，由 core 的 `CLICK_POINT_JS` 算出来。
 * 外壳按「网页视图的宽 ÷ vw」换算成自己的坐标 —— 页面怎么缩放的（全览、站点自己的缩放）外壳不必知道
 */
export interface WebClickPoint {
  x: number;
  y: number;
  vw: number;
}

/** 外壳把鼠标事件送到了没有。页面怎么反应由 core 回头读页面判断 */
export interface WebClickResult {
  ok: boolean;
  error?: string;
}
