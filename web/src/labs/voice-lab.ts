// 实时语音验证：页面录音（带回声消除）→ Go → 百炼；Go 推回的合成音频在页面播放。
import { events, Voice, type AudioEvent, type Timing, type TranscriptEvent } from "@/mygo";

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

// 录音小处理器：把麦克风按 16 kHz 单声道重采样，每 100 ms（1600 个样本）交出一块 16 位 PCM。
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

type Utterance = { sources: AudioBufferSourceNode[]; marked: boolean; endAt: number; stopped: boolean };

let sessionId = "";
let ready = false;
let stream: MediaStream | undefined;
let capture: AudioContext | undefined;
let playback: AudioContext | undefined;
let cursor = 0; // 下一段音频排到播放时间线的哪里，保证各句不重叠
const utterances = new Map<string, Utterance>();
const items = new Map<string, HTMLLIElement>();
const rounds = new Map<string, Timing>();
const usage = { seconds: 0, characters: 0, tokens: 0 };

export function mountVoiceLab(): () => void {
  $("#start").addEventListener("click", start);
  $("#stop").addEventListener("click", stop);
  $("#done").addEventListener("click", answerDone);
  const onKey = (event: KeyboardEvent) => {
    if (event.code !== "Space" || !sessionId) return;
    const target = event.target as HTMLElement;
    if (target.closest("textarea, input")) return;
    event.preventDefault();
    answerDone();
  };
  document.addEventListener("keydown", onKey);

  const offs = [
    events.voiceReady.on((e) => {
      if (e.sessionId !== sessionId) return;
      ready = true;
      setStatus("请回答。答完可以按空格。");
    }),
    events.voiceTranscript.on(onTranscript),
    events.voiceAudio.on(onAudio),
    events.voiceStop.on((e) => {
      if (e.sessionId === sessionId) stopUtterance(e.utteranceId);
    }),
    events.voiceTiming.on((t) => {
      if (t.sessionId !== sessionId) return;
      rounds.set(t.roundId, t);
      renderTiming();
    }),
    events.voiceError.on((e) => {
      if (e.sessionId !== sessionId) return;
      setStatus(e.fallback ? `语音连接断了，应切换为文字模式：${e.message}` : `出错：${e.message}`);
    }),
    events.voiceUsage.on((u) => {
      if (u.sessionId !== sessionId) return;
      usage.seconds = Math.max(usage.seconds, u.durationSeconds ?? 0);
      usage.characters = Math.max(usage.characters, u.characters ?? 0);
      usage.tokens += u.tokens?.total ?? 0;
      renderStats();
    }),
  ];
  resetView();
  // 离开页面：停掉会话和录音，取消订阅
  return () => {
    document.removeEventListener("keydown", onKey);
    for (const off of offs) off();
    if (sessionId) void Voice.stop(sessionId).catch(() => {});
    void teardown();
  };
}

async function start() {
  setButtons(true);
  setStatus("正在连接…");
  resetView();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    playback = new AudioContext();
    try {
      capture = new AudioContext({ sampleRate: 16000 });
    } catch {
      capture = new AudioContext(); // 不支持指定采样率时，由录音小处理器重采样
    }
    const url = URL.createObjectURL(new Blob([workletSource], { type: "text/javascript" }));
    await capture.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const node = new AudioWorkletNode(capture, "pcm-capture");
    node.port.onmessage = (message: MessageEvent<ArrayBuffer>) => push(message.data);
    const mute = capture.createGain();
    mute.gain.value = 0;
    capture.createMediaStreamSource(stream).connect(node);
    node.connect(mute).connect(capture.destination); // 接到输出上才会持续被调用；音量为 0，不回放

    sessionId = await Voice.start({
      model: $<HTMLInputElement>("#model").value.trim(),
      deepModel: "",
      voice: "",
      question: $<HTMLTextAreaElement>("#question").value.trim(),
      terms: $<HTMLInputElement>("#terms").value.split(/[,，、]/).map((s) => s.trim()).filter(Boolean),
      opening: "",
      asrSilenceMs: Number($<HTMLInputElement>("#asrMs").value),
      thinkingPauseMs: Number($<HTMLInputElement>("#thinkMs").value),
      fillerAfterMs: Number($<HTMLInputElement>("#fillerMs").value),
    });
  } catch (error) {
    setStatus(`开始失败：${String(error)}`);
    await teardown();
    setButtons(false);
  }
}

async function stop() {
  if (sessionId) await Voice.stop(sessionId).catch(() => {});
  await teardown();
  setButtons(false);
  setStatus("已结束。");
}

async function teardown() {
  ready = false;
  sessionId = "";
  for (const id of utterances.keys()) stopUtterance(id);
  stream?.getTracks().forEach((t) => t.stop());
  await capture?.close().catch(() => {});
  await playback?.close().catch(() => {});
  stream = capture = playback = undefined;
}

function answerDone() {
  if (sessionId && ready) Voice.answerDone(sessionId).catch((e) => setStatus(String(e)));
}

function push(buffer: ArrayBuffer) {
  if (!sessionId || !ready) return;
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  Voice.pushAudio(sessionId, btoa(binary)).catch(() => {});
}

function onAudio(e: AudioEvent) {
  if (e.sessionId !== sessionId || !playback) return;
  let u = utterances.get(e.utteranceId);
  if (!u) {
    u = { sources: [], marked: false, endAt: 0, stopped: false };
    utterances.set(e.utteranceId, u);
  }
  if (u.stopped) return;
  if (e.pcmBase64) {
    const raw = atob(e.pcmBase64);
    const samples = new Int16Array(raw.length >> 1);
    for (let i = 0; i < samples.length; i++) {
      const v = raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8);
      samples[i] = v > 0x7fff ? v - 0x10000 : v;
    }
    const buffer = playback.createBuffer(1, samples.length, e.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i]! / 0x8000;
    const source = playback.createBufferSource();
    source.buffer = buffer;
    source.connect(playback.destination);
    const at = Math.max(cursor, playback.currentTime + 0.03);
    source.start(at);
    cursor = at + buffer.duration;
    u.sources.push(source);
    u.endAt = cursor;
    if (!u.marked) {
      // 告诉 Go 这一句真正出声的时刻，用来算「说完到出声」
      u.marked = true;
      const unixMs = Date.now() + (at - playback.currentTime) * 1000;
      Voice.markPlayback(sessionId, e.utteranceId, Math.round(unixMs)).catch(() => {});
    }
  }
  if (e.final) {
    const id = e.utteranceId;
    const wait = Math.max(0, (u.endAt - playback.currentTime) * 1000);
    window.setTimeout(() => {
      if (!u!.stopped && sessionId) Voice.markPlaybackDone(sessionId, id).catch(() => {});
      utterances.delete(id);
    }, wait);
  }
}

function stopUtterance(id: string) {
  const u = utterances.get(id);
  if (!u) return;
  u.stopped = true;
  for (const s of u.sources) {
    try {
      s.stop();
    } catch {
      /* 还没开始或已经停了 */
    }
  }
  utterances.delete(id);
  if (playback) cursor = playback.currentTime;
}

function onTranscript(e: TranscriptEvent) {
  if (e.sessionId !== sessionId) return;
  let li = items.get(e.itemId);
  if (!li) {
    li = document.createElement("li");
    li.innerHTML = `<span class="who"></span><span class="text"></span>`;
    items.set(e.itemId, li);
    $("#transcript").append(li);
  }
  li.querySelector(".who")!.textContent = e.who === "user" ? "你" : "面试官";
  li.querySelector(".text")!.textContent = e.text;
  li.classList.toggle("draft", !e.final);
  li.scrollIntoView({ block: "nearest" });
}

const ms = (value: number, base: number) => (value > 0 && base > 0 ? `${value - base} ms` : "—");

function renderTiming() {
  const body = $("#timing").querySelector("tbody")!;
  const list = [...rounds.values()];
  body.replaceChildren(
    ...list.map((t, i) => {
      const base = t.saidDoneMs || t.confirmedMs;
      const tr = document.createElement("tr");
      const cells = [
        `${i + 1}`,
        ms(t.transcriptFinalMs, base),
        ms(t.modelFirstMs, base),
        ms(t.firstClauseMs, base),
        ms(t.synthesisFirstMs, base),
        ms(t.playbackMs, base),
        t.playbackFiller || t.fillerFirstMs > 0 ? "有" : "—",
        t.reason || "—",
      ];
      tr.innerHTML = cells.map((c) => `<td>${c}</td>`).join("");
      if (t.playbackMs > 0 && base > 0 && t.playbackMs - base > 1500) tr.children[5]!.classList.add("slow");
      return tr;
    }),
  );
  renderStats();
}

function renderStats() {
  const delays = [...rounds.values()]
    .map((t) => (t.playbackMs > 0 && (t.saidDoneMs || t.confirmedMs) > 0 ? t.playbackMs - (t.saidDoneMs || t.confirmedMs) : NaN))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const pick = (q: number) => (delays.length ? `${delays[Math.min(delays.length - 1, Math.ceil(q * delays.length) - 1)]} ms` : "—");
  const rows: [string, string][] = [
    ["轮数", `${delays.length}`],
    ["中位数", pick(0.5)],
    ["九成", pick(0.9)],
    ["转写", usage.seconds ? `${usage.seconds} 秒` : "—"],
    ["合成", usage.characters ? `${usage.characters} 字` : "—"],
    ["模型", usage.tokens ? `${usage.tokens} token` : "—"],
  ];
  $("#stats").replaceChildren(
    ...rows.flatMap(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      return [dt, dd];
    }),
  );
}

function resetView() {
  items.clear();
  rounds.clear();
  utterances.clear();
  Object.assign(usage, { seconds: 0, characters: 0, tokens: 0 });
  cursor = 0;
  $("#transcript").replaceChildren();
  $("#timing").querySelector("tbody")!.replaceChildren();
  renderStats();
}

function setButtons(running: boolean) {
  $<HTMLButtonElement>("#start").disabled = running;
  $<HTMLButtonElement>("#stop").disabled = !running;
  $<HTMLButtonElement>("#done").disabled = !running;
}

function setStatus(text: string) {
  $("#vstatus").textContent = text;
}
