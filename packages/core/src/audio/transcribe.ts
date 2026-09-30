import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { putArtifact, readArtifact } from '../artifacts.js';
import type { Db } from '../db/index.js';
import { recordUsage } from '../models/complete.js';
import {
  normalizeBaseUrl, readProviderConfig, readProviderKey, type ProviderEntry,
} from '../models/config.js';
import { newId } from '../util/hash.js';
import { ensureDir, paths } from '../util/paths.js';
import { readWavInfo } from './wav.js';

const run = promisify(execFile);

/**
 * 转写（DESIGN §8.5 / §13.3）。**默认本机，云端逐次可选（2026-09-30 改）。**
 *
 * 本机走 whisper.cpp / faster-whisper。云端要三件事同时成立才走得到：
 * 用户对**某一个**接入点声明过 `accepts_recordings`；每份录音每次转写都显式
 * 选了云端（调用方传 `via: { cloud }`）；走哪里转的写进 `transcribed_via`。
 *
 * **云端永远不是本机失败后的兜底。** 本机引擎不在时抛的是 `NoLocalEngine`，
 * 里面是安装指引 —— 不是「要不要试试云端」。录音里有面试官的声音，
 * 发出去是你替对方做的决定；兜底会把一次「选择」退化成一次「没注意到」。
 */

export type LocalTranscribeEngine = 'whisper-cpp' | 'faster-whisper';
export type Engine = LocalTranscribeEngine | 'cloud';

export interface EngineInfo {
  engine: LocalTranscribeEngine;
  bin: string;
  /** whisper.cpp 需要模型文件路径；faster-whisper 用模型名 */
  model: string;
}

/**
 * 给 whisper 的初始提示。
 *
 * whisper 转中文有两个老毛病：随机冒出繁体、把技术名词音译成汉字
 * （「瑞迪斯」「酷伯内提斯」）。一句说明场景、点名几个术语的提示能压住大半 ——
 * 模型会顺着提示的字形和写法往下接。本机和云端用同一句，免得两条路转出两种字。
 */
export const TRANSCRIBE_PROMPT =
  '以下是一场中文技术面试的录音，有面试官提问和候选人回答。技术术语保留英文原文，如 Redis、Kubernetes、gRPC。';

/**
 * 装哪个模型。准确度主要由模型档位决定，不是由「装了哪个程序」决定。
 * large-v3 最准（Apple Silicon 上 1 小时录音约 10–15 分钟）；turbo 快五倍上下、中文略逊。
 */
const INSTALL_HINT =
  '装其中一个：\n' +
  '· whisper.cpp：brew install whisper-cpp，再下一个模型放到 ~/.cache/whisper/ —— ' +
  'ggml-large-v3.bin 最准（3.1GB）；ggml-large-v3-turbo.bin 快五倍左右、中文略逊（1.6GB）；ggml-medium.bin 再次之\n' +
  '· faster-whisper：pipx install whisper-ctranslate2，首次运行会自动下 large-v3';

export class NoLocalEngine extends Error {
  constructor(detail: string) {
    super(`没有可用的本地转写引擎。${detail}\n\n${INSTALL_HINT}`);
    this.name = 'NoLocalEngine';
  }
}

function which(bin: string): string | null {
  try {
    return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

const MODEL_DIRS = [
  `${process.env.HOME}/.cache/whisper`,
  `${process.env.HOME}/Library/Application Support/whisper`,
  '/opt/homebrew/share/whisper-cpp',
  '/usr/local/share/whisper-cpp',
];

function findGgml(): string | null {
  for (const d of MODEL_DIRS) {
    if (!fs.existsSync(d)) continue;
    const f = fs.readdirSync(d).filter((x) => x.endsWith('.bin')).sort();
    // 有多个就挑最大的 —— 通常就是精度最好的那个
    if (f.length > 0) {
      const withSize = f.map((n) => ({ n, size: fs.statSync(path.join(d, n)).size }));
      withSize.sort((a, b) => b.size - a.size);
      return path.join(d, withSize[0]!.n);
    }
  }
  return null;
}

export function detectEngine(env = process.env, find: (bin: string) => string | null = which): EngineInfo | null {
  const explicitModel = env.ASSIT_WHISPER_MODEL;
  for (const bin of ['whisper-cli', 'whisper-cpp', 'main']) {
    const p = find(bin);
    if (!p) continue;
    const model = explicitModel ?? findGgml();
    if (model) return { engine: 'whisper-cpp', bin: p, model };
  }
  const fw = find('faster-whisper') ?? find('whisper-ctranslate2');
  // large-v3 而不是 medium：慢一些，但转面试录音要的是准，不是快
  if (fw) return { engine: 'faster-whisper', bin: fw, model: explicitModel ?? 'large-v3' };
  return null;
}

export interface EngineStatus {
  engine: EngineInfo | null;
  /** 「whisper.cpp · large-v3」。不带路径 —— 这一行要直接显示在界面上 */
  label: string | null;
  /** 没装时是安装指引；装了但不是最准那一档时是换模型的建议；否则空串 */
  hint: string;
}

/** 模型的显示名：`…/ggml-large-v3.bin` → `large-v3` */
function modelName(model: string): string {
  return path.basename(model).replace(/^ggml-/, '').replace(/\.bin$/, '');
}

/**
 * 本机转写引擎现在是什么状态。
 *
 * 以前「装没装」只有点了转写、失败了才知道。没装时的 hint 就是
 * `NoLocalEngine` 那段安装指引 —— 里面没有「云端」这个选项，那不是本机的替代品
 */
export function engineStatus(env = process.env, find: (bin: string) => string | null = which): EngineStatus {
  const e = detectEngine(env, find);
  if (!e) return { engine: null, label: null, hint: `没有可用的本地转写引擎。\n${INSTALL_HINT}` };
  const name = modelName(e.model);
  return {
    engine: e,
    label: `${e.engine === 'whisper-cpp' ? 'whisper.cpp' : 'faster-whisper'} · ${name}`,
    hint: /^large-v3$/.test(name) ? '' : `换成 large-v3 会更准（现在是 ${name}）。`,
  };
}

export interface TranscribeOptions {
  engine?: EngineInfo;
  language?: string;
  timeoutMs?: number;
  /** 注入用 */
  runner?: (bin: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
  /** 注入用：本机有没有引擎。不传就查 PATH */
  detect?: () => EngineInfo | null;
}

export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
}

export interface Transcript {
  text: string;
  segments: TranscriptSegment[];
  engine: Engine;
}

/** whisper.cpp 的 `[00:00:01.000 --> 00:00:04.000]  文本` 逐行输出。 */
export function parseWhisperOutput(out: string): TranscriptSegment[] {
  const segs: TranscriptSegment[] = [];
  const re = /\[(\d\d):(\d\d):(\d\d)[.,](\d{3})\s*-->\s*(\d\d):(\d\d):(\d\d)[.,](\d{3})\]\s*(.*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(out)) !== null) {
    const text = (m[9] ?? '').trim();
    if (!text) continue;
    segs.push({
      startSec: Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000,
      endSec: Number(m[5]) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000,
      text,
    });
  }
  return segs;
}

export async function transcribeFile(
  wavPath: string,
  opts: TranscribeOptions = {},
): Promise<Transcript> {
  const engine = opts.engine ?? (opts.detect ?? detectEngine)();
  if (!engine) throw new NoLocalEngine('PATH 里找不到 whisper-cli / whisper-cpp / faster-whisper。');
  if (!fs.existsSync(wavPath)) throw new Error(`音频文件不存在：${wavPath}`);

  const runner =
    opts.runner ??
    (async (bin: string, args: string[]) =>
      run(bin, args, { timeout: opts.timeoutMs ?? 30 * 60_000, maxBuffer: 64 * 1024 * 1024 }));

  const lang = opts.language ?? 'zh';
  // 参数名对着两个项目的源码核过（whisper.cpp 的 cli.cpp、whisper-ctranslate2 的 commandline.py）。
  // --vad_filter 跳过静音段：长录音里一大半幻觉句出在静音上
  const args =
    engine.engine === 'whisper-cpp'
      ? ['-m', engine.model, '-f', wavPath, '-l', lang, '-np', '--prompt', TRANSCRIBE_PROMPT]
      : [wavPath, '--model', engine.model, '--language', lang, '--output_format', 'txt', '--output_dir', '-',
         '--initial_prompt', TRANSCRIBE_PROMPT, '--vad_filter', 'True'];

  const { stdout } = await runner(engine.bin, args);
  const segments = parseWhisperOutput(stdout);
  // 认不出时间戳就退回整段文本 —— 有文字总比因为格式不认识而失败好，
  // 但这时候要把「没有分段」如实表达出来（segments 为空），不要伪造一段。
  const text = segments.length > 0 ? segments.map((s) => s.text).join('\n') : stdout.trim();
  if (!text) throw new Error('转写产出为空。检查音频是不是静音，或者模型/语言参数对不对。');
  return { text, segments, engine: engine.engine };
}

// ── 云端转写 ─────────────────────────────────────────────────────────────

/** OpenAI 协议 `/audio/transcriptions` 单次上限 */
export const CLOUD_MAX_BYTES = 25 * 1024 * 1024;
/** 超过上限时按这个长度切段。10 分钟的 16kHz 单声道 WAV 约 19MB，留了余量 */
const SEGMENT_SEC = 600;

export interface CloudTranscribeOptions {
  language?: string;
  /** 注入用：测试不打网 */
  fetchImpl?: typeof fetch;
  /** 注入用：切段。默认调本机 ffmpeg；返回按顺序排好的分段文件 */
  split?: (wavPath: string, outDir: string) => string[];
  /** 注入用：查 ffmpeg 在不在 */
  which?: (bin: string) => string | null;
  maxBytes?: number;
}

function ffmpegSplit(wavPath: string, outDir: string): string[] {
  execFileSync(
    'ffmpeg',
    ['-nostdin', '-y', '-i', wavPath, '-f', 'segment', '-segment_time', String(SEGMENT_SEC),
      '-c', 'copy', path.join(outDir, 'part%03d.wav')],
    { stdio: 'ignore', timeout: 10 * 60_000 },
  );
  return fs.readdirSync(outDir).filter((f) => f.endsWith('.wav')).sort().map((f) => path.join(outDir, f));
}

async function postOne(
  buf: Buffer, entry: ProviderEntry, key: string | null, lang: string, fetchImpl: typeof fetch,
): Promise<{ text: string; segments: TranscriptSegment[] }> {
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'audio/wav' }), 'interview.wav');
  form.append('model', entry.audio_model ?? '');
  form.append('language', lang);
  form.append('response_format', 'verbose_json');
  form.append('prompt', TRANSCRIBE_PROMPT);
  const res = await fetchImpl(`${normalizeBaseUrl(entry.base_url)}/audio/transcriptions`, {
    method: 'POST',
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    body: form,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`云端转写失败（${entry.label || entry.id}，HTTP ${res.status}）：${body.slice(0, 200)}`);
  }
  const j = (await res.json()) as { text?: string; segments?: { start: number; end: number; text: string }[] };
  const segments = (j.segments ?? [])
    .map((x) => ({ startSec: Number(x.start), endSec: Number(x.end), text: String(x.text ?? '').trim() }))
    .filter((x) => x.text);
  return { text: String(j.text ?? '').trim(), segments };
}

/**
 * 把一份 WAV 发给某个接入点的 `/audio/transcriptions`。
 *
 * **调用方负责确认。** 这个函数只管发 —— 检查 `accepts_recordings`、
 * 逐次确认、记下走了哪里，都在 `transcribeRecording` 和界面里。
 *
 * 超过 25MB 用 ffmpeg 按 10 分钟切段，逐段转、时间戳加上偏移再拼回。
 * 没有 ffmpeg 就明说，不截断、不静默只转前 25MB。
 */
export async function transcribeFileCloud(
  wavPath: string,
  entry: ProviderEntry,
  key: string | null,
  opts: CloudTranscribeOptions = {},
): Promise<Transcript> {
  if (!fs.existsSync(wavPath)) throw new Error(`音频文件不存在：${wavPath}`);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const lang = opts.language ?? 'zh';
  const max = opts.maxBytes ?? CLOUD_MAX_BYTES;

  const whole = fs.readFileSync(wavPath);
  let parts: Buffer[] = [whole];
  if (whole.length > max) {
    const has = (opts.which ?? which)('ffmpeg');
    if (!has && !opts.split) {
      throw new Error(
        `录音 ${(whole.length / 1048576).toFixed(0)}MB，超过云端单次 25MB 的上限。` +
          '装上 ffmpeg 会自动按 10 分钟切段再转；或者改用本机转写。',
      );
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${newId('cut_')}-`));
    try {
      parts = (opts.split ?? ffmpegSplit)(wavPath, dir).map((f) => fs.readFileSync(f));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (parts.length === 0) throw new Error('切段没有产出任何文件，没法转写');
  }

  const texts: string[] = [];
  const segments: TranscriptSegment[] = [];
  let offset = 0;
  for (const buf of parts) {
    const r = await postOne(buf, entry, key, lang, fetchImpl);
    for (const sg of r.segments) {
      segments.push({ startSec: sg.startSec + offset, endSec: sg.endSec + offset, text: sg.text });
    }
    if (r.text) texts.push(r.text);
    // 偏移按这一段实际多长算，不按 600 秒估：最后一段、以及切点不齐的时候都对得上
    offset += readWavInfo(buf)?.durationSec ?? SEGMENT_SEC;
  }
  // 没有 segments 就只留整段文本，如实表达「没有分段」，不伪造时间戳
  const text = segments.length > 0 ? segments.map((x) => x.text).join('\n') : texts.join('\n');
  if (!text) throw new Error('云端转写产出为空。检查音频是不是静音，或者转写模型名对不对。');
  return { text, segments, engine: 'cloud' };
}

export interface SavedTranscript {
  recordingId: string;
  sha256: string;
  text: string;
  segments: TranscriptSegment[];
  /** 这段文字是在哪转的：whisper-cpp / faster-whisper / cloud:<接入点>。老记录是 null */
  via: string | null;
}

/**
 * 读回已经转写过的文本。
 *
 * 音频 30 天后自动删，转写留着 —— 所以这个函数在音频早就不在了的行上
 * 仍然要能工作，复盘看的正是这份文字。
 */
export function readTranscript(db: Db, recordingId: string): SavedTranscript | null {
  const r = db
    .prepare(
      'SELECT transcript_sha256, transcript_segments_sha256, transcribed_via FROM interview_recordings WHERE id = ?',
    )
    .get(recordingId) as
    | { transcript_sha256: string | null; transcript_segments_sha256: string | null; transcribed_via: string | null }
    | undefined;
  if (!r?.transcript_sha256) return null;
  const text = readArtifact(r.transcript_sha256, 'transcript.txt').toString('utf8');
  // 分段那份是可选的：认不出时间戳的引擎只留了整段文本
  let segments: TranscriptSegment[] = [];
  if (r.transcript_segments_sha256) {
    segments = JSON.parse(
      readArtifact(r.transcript_segments_sha256, 'segments.json').toString('utf8'),
    ) as TranscriptSegment[];
  }
  return { recordingId, sha256: r.transcript_sha256, text, segments, via: r.transcribed_via };
}

export interface TranscribeRecordingResult {
  recordingId: string;
  sha256: string;
  chars: number;
  segments: number;
  engine: Engine;
  /** 写进记录行的那个值：whisper-cpp / faster-whisper / cloud:<接入点 id> */
  via: string;
}

export interface TranscribeRecordingOptions extends TranscribeOptions, CloudTranscribeOptions {
  /**
   * 在哪转。默认本机。云端必须由调用方显式传 —— 界面上是用户每次选、每次确认之后才传的。
   * 没传就是本机，本机不在就报本机不在，**不会**自己去找一个声明过的云端接入点
   */
  via?: 'local' | { cloud: string };
  /** 注入用：读 key。默认读系统钥匙串 */
  readKey?: (id: string) => string | null;
}

/**
 * 转写一份已入库的录音，把结果也存成内容寻址 artifact。
 *
 * 转写文本和音频分开存：音频 30 天后自动删，转写留着 ——
 * 结构化的问答记录不含声纹，却是复盘唯一需要的东西。
 */
export async function transcribeRecording(
  db: Db,
  recordingId: string,
  opts: TranscribeRecordingOptions = {},
): Promise<TranscribeRecordingResult> {
  const r = db
    .prepare('SELECT file, status FROM interview_recordings WHERE id = ?')
    .get(recordingId) as { file: string | null; status: string } | undefined;
  if (!r) throw new Error(`找不到录音 ${recordingId}`);
  if (!r.file || !fs.existsSync(r.file)) {
    throw new Error(`录音 ${recordingId} 的音频文件已不在（status=${r.status}）。过期清理会删音频但保留记录行。`);
  }

  const via = opts.via ?? 'local';
  let t: Transcript;
  let viaTag: string;
  if (via === 'local') {
    t = await transcribeFile(r.file, opts);
    viaTag = t.engine;
  } else {
    const entry = readProviderConfig().providers.find((p) => p.id === via.cloud);
    if (!entry) throw new Error(`找不到接入点「${via.cloud}」。去设置里看一眼它还在不在。`);
    const name = entry.label || entry.id;
    if (entry.protocol !== 'openai') {
      throw new Error(`「${name}」用的是 Anthropic 协议，没有转写接口。选一个 OpenAI 协议的接入点，或者改用本机转写。`);
    }
    if (!entry.accepts_recordings || !entry.audio_model) {
      throw new Error(
        `「${name}」没有声明可以处理面试录音。去设置里给它勾上「允许把面试录音发给它」，并填上转写用的模型名。`,
      );
    }
    t = await transcribeFileCloud(r.file, entry, (opts.readKey ?? readProviderKey)(entry.id), opts);
    viaTag = `cloud:${entry.id}`;
    // 用量照样记账：它不经 complete() 路由（没有「转写」这个路由任务），
    // 但这一次确实花了这个接入点的钱、确实把 nda 级的东西发了出去
    recordUsage(db, {
      task: 'transcribe', provider: `api:${entry.id}`, model: entry.audio_model,
      redaction_level: 'secrets', visibility: 'nda', cache_hit: 0,
    });
  }
  const stored = putArtifact(db, 'interview_transcript', 'transcript.txt', t.text);

  // 分段带时间戳的那份也留一份，逐答分析要靠它定位。
  // 它的 hash 必须单独记 —— 内容不同，落的就是另一个目录，
  // 不记下来等于写进去就找不回来了
  let segmentsSha: string | null = null;
  if (t.segments.length > 0) {
    ensureDir(paths.artifacts);
    segmentsSha = putArtifact(
      db, 'interview_transcript_segments', 'segments.json',
      JSON.stringify(t.segments, null, 2),
    ).sha256;
  }
  // 走哪里转的和转写一起落：复盘时「这段文字经过谁的手」是事实的一部分
  db.prepare(
    `UPDATE interview_recordings
        SET transcript_sha256 = ?, transcript_segments_sha256 = ?, transcribed_via = ?
      WHERE id = ?`,
  ).run(stored.sha256, segmentsSha, viaTag, recordingId);

  return {
    recordingId,
    sha256: stored.sha256,
    chars: t.text.length,
    segments: t.segments.length,
    engine: t.engine,
    via: viaTag,
  };
}
