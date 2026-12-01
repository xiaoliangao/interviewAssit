// 实时语音模拟面试的声音部分（INT-20～23）：页面录音交给 Go，Go 推回的合成音频在页面排队播放。
// 录音按 16 kHz 单声道重采样，每 100 ms（1600 个样本、3200 字节）交出一块 16 位小端 PCM；开回声消除。
// 录音和播放都只在本机页面里，不存文件。
import type { AudioEvent } from "@/mygo";

const workletSource = `
class PCMCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.pos = 0;
    this.prev = 0;
    this.out = new Int16Array(1600);
    this.n = 0;
  }
  process(inputs) {
    const x = inputs[0] && inputs[0][0];
    if (!x || x.length === 0) return true;
    while (this.pos < x.length) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      const a = i < 0 ? this.prev : x[i];
      const b = i + 1 < x.length ? x[i + 1] : x[x.length - 1];
      const v = Math.max(-1, Math.min(1, a + (b - a) * f));
      this.out[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      if (this.n === this.out.length) {
        this.port.postMessage(this.out.buffer, [this.out.buffer]);
        this.out = new Int16Array(1600);
        this.n = 0;
      }
      this.pos += this.step;
    }
    this.pos -= x.length;
    this.prev = x[x.length - 1];
    return true;
  }
}
registerProcessor("pcm-capture", PCMCapture);
`;

// 交给 Voice.StartPrepared 的麦克风状态
export type MicState = "ready" | "denied" | "unavailable" | "unknown";

// 问一次麦克风：拿到了返回录音流；被拒绝、没有设备分别报出来，V 据此直接走文字。
export async function openMicrophone(): Promise<{ state: MicState; stream?: MediaStream }> {
  if (!navigator.mediaDevices?.getUserMedia) return { state: "unavailable" };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    return { state: "ready", stream };
  } catch (e) {
    const name = e instanceof DOMException ? e.name : "";
    if (name === "NotAllowedError" || name === "SecurityError") return { state: "denied" };
    if (name === "NotFoundError" || name === "OverconstrainedError" || name === "NotReadableError")
      return { state: "unavailable" };
    return { state: "unknown" };
  }
}

function toBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

// 录音：start 之后每 100 ms 回调一块 Base64 的 PCM。
export class Capture {
  private ctx?: AudioContext;
  private node?: AudioWorkletNode;
  constructor(private stream: MediaStream) {}

  async start(onFrame: (pcmBase64: string) => void) {
    try {
      this.ctx = new AudioContext({ sampleRate: 16000 });
    } catch {
      this.ctx = new AudioContext(); // 不支持指定采样率时，由录音小处理器重采样
    }
    const url = URL.createObjectURL(new Blob([workletSource], { type: "text/javascript" }));
    try {
      await this.ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const node = new AudioWorkletNode(this.ctx, "pcm-capture");
    node.port.onmessage = (m: MessageEvent<ArrayBuffer>) => onFrame(toBase64(m.data));
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.ctx.createMediaStreamSource(this.stream).connect(node);
    node.connect(mute).connect(this.ctx.destination); // 接到输出上才会持续被调用；音量为 0，不回放
    this.node = node;
  }

  async close() {
    if (this.node) this.node.port.onmessage = null;
    this.stream.getTracks().forEach((t) => t.stop());
    await this.ctx?.close().catch(() => {});
    this.ctx = this.node = undefined;
  }
}

type Utterance = { sources: AudioBufferSourceNode[]; marked: boolean; endAt: number; stopped: boolean };

// 播放：各句按到达顺序排在同一条时间线上，不重叠。第一个样本出声、整句播完各回报一次 Unix 毫秒时刻
// （Voice.MarkPlayback、Voice.MarkPlaybackDoneAt），V 据此只把真正播出的句子记进转写。
export class Playback {
  private ctx: AudioContext;
  private cursor = 0;
  private utterances = new Map<string, Utterance>();
  private timers = new Set<number>();

  constructor(
    private onStart: (utteranceId: string, unixMs: number) => void,
    private onDone: (utteranceId: string, unixMs: number) => void,
  ) {
    // 要在点击里建：WebKit 只允许用户操作后出声
    this.ctx = new AudioContext();
    void this.ctx.resume().catch(() => {});
  }

  push(e: AudioEvent) {
    let u = this.utterances.get(e.utteranceId);
    if (!u) {
      u = { sources: [], marked: false, endAt: 0, stopped: false };
      this.utterances.set(e.utteranceId, u);
    }
    if (u.stopped) return;
    if (e.pcmBase64) {
      const raw = atob(e.pcmBase64);
      const n = raw.length >> 1;
      const buffer = this.ctx.createBuffer(1, Math.max(n, 1), e.sampleRate || 24000);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < n; i++) {
        const v = raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8);
        channel[i] = (v > 0x7fff ? v - 0x10000 : v) / 0x8000;
      }
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.ctx.destination);
      const at = Math.max(this.cursor, this.ctx.currentTime + 0.03);
      source.start(at);
      this.cursor = at + buffer.duration;
      u.sources.push(source);
      u.endAt = this.cursor;
      if (!u.marked) {
        u.marked = true;
        this.onStart(e.utteranceId, Math.round(Date.now() + (at - this.ctx.currentTime) * 1000));
      }
    }
    if (e.final) {
      const id = e.utteranceId;
      const utterance = u;
      const wait = Math.max(0, (utterance.endAt - this.ctx.currentTime) * 1000);
      const timer = window.setTimeout(() => {
        this.timers.delete(timer);
        if (!utterance.stopped && utterance.marked) this.onDone(id, Date.now());
        this.utterances.delete(id);
      }, wait);
      this.timers.add(timer);
    }
  }

  stop(utteranceId: string) {
    const u = this.utterances.get(utteranceId);
    if (!u) return;
    u.stopped = true;
    for (const s of u.sources) {
      try {
        s.stop();
      } catch {
        /* 还没开始或已经停了 */
      }
    }
    this.utterances.delete(utteranceId);
    this.cursor = this.ctx.currentTime;
  }

  async close() {
    for (const id of [...this.utterances.keys()]) this.stop(id);
    for (const t of this.timers) window.clearTimeout(t);
    this.timers.clear();
    await this.ctx.close().catch(() => {});
  }
}
