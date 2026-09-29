import { StringDecoder } from 'node:string_decoder';
import type { Channel, HostChannel } from './index.js';

/**
 * 外壳 ⟷ sidecar 之间的帧格式：一行一个 JSON，`\n` 分隔。
 *
 * 为什么是 stdio 上的 JSON 行，而不是 Electron 的 utilityProcess 或本地 HTTP：
 *
 * - utilityProcess 的通道是 Electron 独有的，换成 SwiftUI 外壳就没有了。
 *   这层传输的全部意义就是外壳可替换，用一个绑死 Electron 的机制没有道理。
 * - 本地 HTTP 要挑端口、要防别的程序连上来，而 stdio 天然只有父进程能读写。
 * - JSON 行是两边都不用库就能实现的最小交集 —— Swift 侧 `JSONDecoder` 直接能读。
 *
 * 调用是双向的：宿主发 `call`，sidecar 回 `reply`；sidecar 也可以发 `host-call`
 * 反过来要外壳的能力（见 HostProtocol），宿主回 `host-reply`。
 */

export type Frame =
  /** 宿主 → sidecar：一次调用，等回复 */
  | { t: 'call'; id: number; ch: Channel; args: unknown[] }
  /** 宿主 → sidecar：不等回复。录音每 100ms 一帧，往返确认只会拖慢音频回调 */
  | { t: 'notify'; ch: Channel; args: unknown[] }
  /** sidecar → 宿主：调用的结果 */
  | { t: 'reply'; id: number; ok: true; data: unknown }
  | { t: 'reply'; id: number; ok: false; error: string }
  /** sidecar → 宿主：反过来要一项外壳能力 */
  | { t: 'host-call'; id: number; ch: HostChannel; args: unknown[] }
  /** 宿主 → sidecar：反向调用的结果 */
  | { t: 'host-reply'; id: number; ok: true; data: unknown }
  | { t: 'host-reply'; id: number; ok: false; error: string }
  /** sidecar → 宿主：起来了。宿主拿到它才开始发调用 */
  | { t: 'ready'; pid: number; dataDir: string; dbPath: string }
  /** sidecar → 宿主：日志。不走 stderr 是为了和帧保持同一个顺序 */
  | { t: 'log'; line: string };

/** 二进制在 JSON 里的样子。录音的 PCM 帧靠它过河 */
interface B64 {
  __b64: string;
}

function isB64(v: unknown): v is B64 {
  return typeof v === 'object' && v !== null && typeof (v as B64).__b64 === 'string';
}

/**
 * JSON 装不下 ArrayBuffer，这里转成 base64 再还原。
 *
 * 只对参数做一层浅转换 —— 深度遍历每个调用的每个字段，代价会摊在全部通道上，
 * 而需要它的从来只有一两个。
 *
 * 眼下**一个都没有**：唯一用过它的是录音的 PCM 分片，而应用内录制已经去掉了
 * （DESIGN §8.5）。这段留着不是因为舍不得删，而是「参数里能放二进制」
 * 是传输层的一条语义，删了之后下一个需要它的通道会重新发明一遍，
 * 而重新发明的那次多半不会想到 ArrayBuffer 和 TypedArray 要分开处理。
 */
export function encodeArgs(args: readonly unknown[]): unknown[] {
  return args.map((a) => {
    if (a instanceof ArrayBuffer) return { __b64: Buffer.from(a).toString('base64') };
    if (ArrayBuffer.isView(a)) {
      return { __b64: Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64') };
    }
    return a;
  });
}

export function decodeArgs(args: readonly unknown[]): unknown[] {
  return args.map((a) => {
    if (isB64(a)) {
      const buf = Buffer.from(a.__b64, 'base64');
      // 回到 ArrayBuffer：handler 签名写的是 ArrayBuffer，不是 Buffer
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    return a;
  });
}

/**
 * 把字节流切成一行一个 JSON。
 *
 * 不能假设一次 data 事件正好是一帧：管道会把长帧切开，也会把短帧粘在一起。
 * 这个函数踩过的就是这两件事。
 */
export function lineSplitter(onFrame: (f: Frame) => void): (chunk: Buffer) => void {
  // StringDecoder 而不是 chunk.toString('utf8')：管道会把一个多字节字符从中间切开，
  // 而 toString 对半个字符的处理是吐一个 U+FFFD 替换字符 —— 帧里的中文就此损坏，
  // 而且 JSON.parse 照样成功，坏的是内容不是结构，没有任何地方会报错。
  // 这个类会把不完整的那几个字节留到下一块再拼。
  const decoder = new StringDecoder('utf8');
  let buf = '';
  return (chunk: Buffer): void => {
    buf += decoder.write(chunk);
    let nl = buf.indexOf('\n');
    while (nl >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim()) {
        try {
          onFrame(JSON.parse(line) as Frame);
        } catch {
          // 半行 JSON 只会出现在 sidecar 崩溃时。吞掉它，让退出事件去报错，
          // 比在这里抛一个没有上下文的解析异常有用。
        }
      }
      nl = buf.indexOf('\n');
    }
  };
}

export function writeFrame(stream: { write: (s: string) => unknown }, f: Frame): void {
  stream.write(`${JSON.stringify(f)}\n`);
}
