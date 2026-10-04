import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { putArtifact, readArtifact } from '../artifacts.js';
import type { Db } from '../db/index.js';
import { recordUsage } from '../models/complete.js';
import {
  normalizeBaseUrl, readProviderConfig, readProviderKey, type ProviderEntry,
} from '../models/config.js';
import { newId } from '../util/hash.js';
import { ensureDir, paths } from '../util/paths.js';
import { isEngineWav, toEngineWav, whichBin, type ConvertDeps } from './convert.js';
import { readWavInfo } from './wav.js';

const run = promisify(execFile);

/**
 * 转写（DESIGN §8.5 / §13.3）。**默认本机，云端逐次可选（2026-09-30 改）。**
 *
 * 本机有三种引擎，按这个顺序挑（2026-10-04 加了第一种之外的排序理由）：
 *
 * 1. whisper.cpp —— 只在**你自己下过模型**时才算数。装了几个 GB 的模型是一个明确的选择，
 *    有它就用它
 * 2. faster-whisper —— 同理，你自己装的
 * 3. 系统语音识别（apple-speech）—— macOS 自带的本机识别，经随 App 带的 `cv-transcribe` 小工具调用。
 *    模型由系统管理，**不占这个应用的空间**，什么都不用装。这是没装 whisper 时的默认
 *
 * 系统那条排在最后不是因为它差，是因为前两条只有用户自己动手才会出现 ——
 * 出现了就说明他要的是那个。
 *
 * 云端要三件事同时成立才走得到：用户对**某一个**接入点声明过 `accepts_recordings`；
 * 每份录音每次转写都显式选了云端（调用方传 `via: { cloud }`）；走哪里转的写进 `transcribed_via`。
 *
 * **云端永远不是本机失败后的兜底。** 本机引擎不在时抛的是 `NoLocalEngine`，
 * 里面是安装 / 启用指引 —— 不是「要不要试试云端」。录音里有面试官的声音，
 * 发出去是你替对方做的决定；兜底会把一次「选择」退化成一次「没注意到」。
 */

export type LocalTranscribeEngine = 'apple-speech' | 'whisper-cpp' | 'faster-whisper';
export type Engine = LocalTranscribeEngine | 'cloud';

export interface EngineInfo {
  engine: LocalTranscribeEngine;
  bin: string;
  /**
   * whisper.cpp：模型文件路径；faster-whisper：模型名；
   * apple-speech：系统的哪一个识别模型（speech 长音频 / dictation 听写 / legacy 旧接口）
   */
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
 * 系统识别没有「初始提示」，有的是一张偏置词表（contextualStrings）：告诉它这些词可能出现。
 * 和上面那句同一个用意。词表不宜长 —— 偏置太多会把不相干的音也往这些词上凑
 */
export const TRANSCRIBE_TERMS = [
  'Redis', 'Kubernetes', 'gRPC', 'MySQL', 'Kafka', 'Docker', 'Java', 'Golang', 'Python', 'React',
];

/**
 * 装哪个 whisper 模型。准确度主要由模型档位决定，不是由「装了哪个程序」决定。
 * large-v3 最准（Apple Silicon 上 1 小时录音约 10–15 分钟）；量化过的 turbo 小到五分之一、中文略逊。
 */
const WHISPER_HINT =
  '也可以自己装 whisper（要另下模型）：\n' +
  '· whisper.cpp：brew install whisper-cpp，再下一个模型放到 ~/.cache/whisper/ —— ' +
  'ggml-large-v3.bin 最准（3.1GB）；ggml-large-v3-turbo-q5_0.bin 约 550MB、中文略逊；ggml-medium.bin 再次之\n' +
  '· faster-whisper：pipx install whisper-ctranslate2，首次运行会自动下 large-v3（约 3GB）';

const SYSTEM_SETTINGS_HINT =
  '去「系统设置 → 键盘 → 听写」把中文打开，等语言包下完 —— 用的是系统自带的本机识别，不用另装东西，也不占应用空间。';

export class NoLocalEngine extends Error {
  /** `hint` 不传就是 whisper 的安装指引 —— 这里没有「云端」这一项，那不是本机的替代品 */
  constructor(detail: string, hint = WHISPER_HINT) {
    super(`没有可用的本地转写引擎。${detail}${hint ? `\n\n${hint}` : ''}`);
    this.name = 'NoLocalEngine';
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

// ── 系统语音识别（cv-transcribe）──────────────────────────────────────────

export type AppleBackendId = 'speech' | 'dictation' | 'legacy';

export interface AppleBackend {
  id: AppleBackendId;
  /** installed：现在就能用；downloadable：系统支持、资源没下；downloading；unsupported；denied：没给权限 */
  state: 'installed' | 'downloadable' | 'downloading' | 'unsupported' | 'denied';
  detail?: string;
}

/** `cv-transcribe status` 的输出 */
export interface AppleProbe {
  bin: string;
  macos: string;
  backends: AppleBackend[];
  /** 不指定后端时会用哪一条。都不可用时是 null */
  ready: AppleBackendId | null;
}

/**
 * 随 App 带的那个小工具在哪。
 *
 * 外壳起 sidecar 时把自己旁边那份指过来（`ASSIT_TRANSCRIBE_BIN`）—— 打包和开发两种布局
 * 都是「和外壳的可执行文件放在一起」，所以外壳一个判断就够。没有外壳的时候（开发树里跑 CLI）
 * 找 `swift build` 的产物；再没有就看 PATH。
 */
export function findAppleTool(
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = fs.existsSync,
  find: (bin: string) => string | null = whichBin,
): string | null {
  const explicit = env.ASSIT_TRANSCRIBE_BIN;
  if (explicit) return exists(explicit) ? explicit : null;
  if (process.platform !== 'darwin') return null;
  // 打成单文件的 sidecar 里这条路径算出来是 .app 里的某个不存在的位置，自然落空。
  // debug 和 release 都在时取新编的那份：打包留下的旧 release 不该盖住刚改过的 debug
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const built = ['debug', 'release']
    .map((conf) => path.join(root, 'apps/macos/.build', conf, 'cv-transcribe'))
    .filter((p) => exists(p))
    .sort((a, b) => mtime(b) - mtime(a));
  return built[0] ?? find('cv-transcribe');
}

function mtime(p: string): number {
  try { return fs.statSync(p).mtimeMs; } catch { return 0; }
}

/** 问那个工具：这台机器上系统识别现在是什么状态。工具不在、或者起不来，就是 null */
export function probeApple(
  bin: string | null = findAppleTool(),
  exec: (bin: string, args: string[]) => string = (b, a) =>
    execFileSync(b, a, { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] }),
): AppleProbe | null {
  if (!bin) return null;
  try {
    const j = JSON.parse(exec(bin, ['status', '--locale', 'zh-CN'])) as Omit<AppleProbe, 'bin'>;
    if (!Array.isArray(j.backends)) return null;
    return { bin, macos: String(j.macos ?? ''), backends: j.backends, ready: j.ready ?? null };
  } catch {
    return null;
  }
}

export interface DetectDeps {
  /** 查一个命令在不在 PATH 上 */
  find?: (bin: string) => string | null;
  /** 系统识别的状态。不传就去找工具、问它 */
  apple?: () => AppleProbe | null;
}

function appleOf(deps: DetectDeps, env: NodeJS.ProcessEnv): AppleProbe | null {
  return deps.apple ? deps.apple() : probeApple(findAppleTool(env, fs.existsSync, deps.find ?? whichBin));
}

export function detectEngine(
  env: NodeJS.ProcessEnv = process.env,
  find: (bin: string) => string | null = whichBin,
  apple?: () => AppleProbe | null,
): EngineInfo | null {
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
  const a = appleOf({ find, apple }, env);
  if (a?.ready) return { engine: 'apple-speech', bin: a.bin, model: a.ready };
  return null;
}

export interface EngineStatus {
  engine: EngineInfo | null;
  /** 「系统语音识别 · 听写模型」「whisper.cpp · large-v3」。不带路径 —— 这一行要直接显示在界面上 */
  label: string | null;
  /** 没装时是安装 / 启用指引；装了但有更好选择时是建议；否则空串 */
  hint: string;
  /** 占多少空间，一句人话。系统管理的就说不占应用空间；量不出来是 null，不猜 */
  space: string | null;
  /** 系统那个为长录音做的模型可以下载。只在用户点了之后才下，转写本身从不触发 */
  canInstallSystemModel: boolean;
}

/** 模型的显示名：`…/ggml-large-v3.bin` → `large-v3` */
function modelName(model: string): string {
  return path.basename(model).replace(/^ggml-/, '').replace(/\.bin$/, '');
}

const APPLE_MODEL_NAME: Record<string, string> = {
  speech: '长音频模型',
  dictation: '听写模型',
  legacy: '听写（旧接口）',
};

function gb(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)}GB` : `${Math.round(bytes / 1024 ** 2)}MB`;
}

/**
 * 本机一条引擎都用不了的时候，下一步是什么。系统识别排在前面、按「最可能卡在哪」说；
 * whisper 的安装指引垫在后面。**这里没有「改用云端」这一项** —— 那不是本机的替代品
 */
function noEngineHint(a: AppleProbe | null): string {
  if (!a) return WHISPER_HINT;
  const s = (id: AppleBackendId) => a.backends.find((b) => b.id === id)?.state;
  let first = SYSTEM_SETTINGS_HINT;
  if (s('speech') === 'downloading') first = '系统正在下载中文转写模型，下完就能转写。';
  else if (s('legacy') === 'denied') first = '没有语音识别权限。去「系统设置 → 隐私与安全性 → 语音识别」把本应用打开。';
  else if (s('speech') === 'downloadable') {
    first = '点「下载系统转写模型」，让系统把中文模型下下来（由系统下载和管理，不占应用空间）；或者' + SYSTEM_SETTINGS_HINT;
  }
  return `${first}\n\n${WHISPER_HINT}`;
}

/**
 * 本机转写引擎现在是什么状态。
 *
 * 以前「装没装」只有点了转写、失败了才知道。没装时的 hint 就是
 * `NoLocalEngine` 那段指引 —— 里面没有「云端」这个选项，那不是本机的替代品
 */
export function engineStatus(
  env: NodeJS.ProcessEnv = process.env,
  find: (bin: string) => string | null = whichBin,
  apple?: () => AppleProbe | null,
): EngineStatus {
  // 系统识别只问一次：detectEngine 和下面的 hint 都要用，工具起一次一百多毫秒
  const probe = appleOf({ find, apple }, env);
  const e = detectEngine(env, find, () => probe);
  const canInstallSystemModel = probe?.backends.some((b) => b.id === 'speech' && b.state === 'downloadable') ?? false;
  if (!e) {
    return {
      engine: null, label: null, space: null, canInstallSystemModel,
      hint: `没有可用的本地转写引擎。\n${noEngineHint(probe)}`,
    };
  }
  if (e.engine === 'apple-speech') {
    return {
      engine: e,
      label: `系统语音识别 · ${APPLE_MODEL_NAME[e.model] ?? e.model}`,
      space: '由系统管理，不占应用空间',
      canInstallSystemModel,
      // 不说「换了会更准」：中文上两者孰优没有在这台机器上对比过，只说它是做什么的
      hint: canInstallSystemModel
        ? '系统另有一个为长录音（会议、访谈）做的识别模型，可以下载来用。'
        : probe?.backends.some((b) => b.id === 'speech' && b.state === 'downloading')
          ? '系统正在下载那个为长录音做的识别模型，下完之后转写会自动换用它。'
          : '',
    };
  }
  const name = modelName(e.model);
  let space: string | null = null;
  if (e.engine === 'whisper-cpp') {
    try { space = `模型 ${gb(fs.statSync(e.model).size)}`; } catch { space = null; }
  }
  return {
    engine: e,
    label: `${e.engine === 'whisper-cpp' ? 'whisper.cpp' : 'faster-whisper'} · ${name}`,
    space,
    // 你自己装的 whisper 排在系统识别前面，这时候下系统模型也用不上，不摆这个按钮
    canInstallSystemModel: false,
    hint: /^large-v3$/.test(name) ? '' : `换成 large-v3 会更准（现在是 ${name}）。`,
  };
}

/**
 * 让系统把那个为长录音做的识别模型下下来。只在用户点了之后才调 ——
 * 下载的是 Apple 的模型，不碰任何录音；下到哪、占多少由系统管。
 */
export async function installSystemModel(
  opts: { bin?: string | null; runner?: TranscribeOptions['runner'] } = {},
): Promise<void> {
  const bin = opts.bin === undefined ? findAppleTool() : opts.bin;
  if (!bin) throw new Error('这台机器上没有系统语音识别的工具（只在 macOS 上有）。');
  const runner = opts.runner ??
    (async (b: string, a: string[]) => run(b, a, { timeout: 60 * 60_000, maxBuffer: 1024 * 1024 }));
  try {
    await runner(bin, ['install', '--locale', 'zh-CN']);
  } catch (err) {
    throw new Error(appleError(err) ?? `系统没能下载转写模型：${(err as Error).message}`);
  }
}

export interface TranscribeOptions extends ConvertDeps {
  engine?: EngineInfo;
  language?: string;
  timeoutMs?: number;
  /** 注入用 */
  runner?: (bin: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
  /** 注入用：本机有没有引擎。不传就查 PATH 和系统识别 */
  detect?: () => EngineInfo | null;
  /** 注入用：转成 16kHz 单声道 WAV。默认 ffmpeg，macOS 上没装就用系统自带的 afconvert */
  toWav?: (src: string, dst: string) => void;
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

/** `cv-transcribe transcribe` 的 stdout：一行 JSON，段已经按句切好、带起止秒数 */
export function parseAppleOutput(out: string): TranscriptSegment[] {
  const line = out.trim().split('\n').filter(Boolean).pop() ?? '';
  const j = JSON.parse(line) as { segments?: { start: number; end: number; text: string }[]; error?: unknown };
  if (!Array.isArray(j.segments)) throw new Error('系统语音识别没有返回分段');
  // 时间戳必须真是数字：Number(null) 是 0，放过去就给一段没有时间的话编出一个「第 0 秒」
  return j.segments
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end))
    .map((s) => ({ startSec: s.start, endSec: s.end, text: String(s.text ?? '').trim() }))
    .filter((s) => s.text);
}

/**
 * 工具失败时 stdout 上那行 `{"error":{code,message}}` 里的话。认不出就是 null。
 * 它的 message 本来就是写给人看的（缺资源时就是启用指引），原样往上递
 */
function appleError(err: unknown): string | null {
  const out = (err as { stdout?: string })?.stdout;
  if (!out) return null;
  try {
    const j = JSON.parse(String(out).trim().split('\n').pop() ?? '') as { error?: { message?: string } };
    return j.error?.message ?? null;
  } catch {
    return null;
  }
}

function appleCode(err: unknown): string | null {
  try {
    const out = String((err as { stdout?: string })?.stdout ?? '').trim().split('\n').pop() ?? '';
    return (JSON.parse(out) as { error?: { code?: string } }).error?.code ?? null;
  } catch {
    return null;
  }
}

/** `zh` → `zh-CN`。系统识别要的是地区，不只是语言 */
function localeOf(lang: string): string {
  return lang === 'zh' ? 'zh-CN' : lang;
}

/**
 * 交给引擎之前，保证手上是一份 16kHz 单声道 WAV。
 *
 * 存档里放的是原件（m4a / mp3 / 任意采样率的 WAV），引擎要的是同一种 WAV ——
 * 是就原样给，不是就临时转一份，用完就删。这一份临时文件是整条链路里
 * 唯一一份「转出来的」音频，它活不过这一次转写。
 */
export async function withEngineWav<T>(
  file: string,
  opts: Pick<TranscribeOptions, 'toWav' | 'which' | 'run' | 'platform'>,
  fn: (wav: string) => Promise<T>,
): Promise<T> {
  // 只读头：格式块都在最前面，一小时的 WAV 不必整份读进内存才知道它是不是 16k
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(64 * 1024);
  const n = fs.readSync(fd, head, 0, head.length, 0);
  fs.closeSync(fd);
  if (isEngineWav(head.subarray(0, n))) return fn(file);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${newId('wav_')}-`));
  const tmp = path.join(dir, 'engine.wav');
  try {
    (opts.toWav ?? ((s: string, d: string) => toEngineWav(s, d, opts)))(file, tmp);
    if (!fs.existsSync(tmp)) throw new Error('转换没有产出文件，没法转写');
    return await fn(tmp);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function transcribeFile(
  audioPath: string,
  opts: TranscribeOptions = {},
): Promise<Transcript> {
  const engine = opts.engine ?? (opts.detect ?? (() => detectEngine()))();
  if (!engine) {
    // 注入了 detect 的是测试：不去问真机上的系统识别
    throw new NoLocalEngine('', noEngineHint(opts.detect ? null : probeApple()));
  }
  if (!fs.existsSync(audioPath)) throw new Error(`音频文件不存在：${audioPath}`);

  const runner =
    opts.runner ??
    (async (bin: string, args: string[]) =>
      run(bin, args, { timeout: opts.timeoutMs ?? 30 * 60_000, maxBuffer: 64 * 1024 * 1024 }));

  const lang = opts.language ?? 'zh';
  return withEngineWav(audioPath, opts, async (wavPath) => {
    if (engine.engine === 'apple-speech') {
      let stdout: string;
      try {
        ({ stdout } = await runner(engine.bin, [
          'transcribe', wavPath, '--locale', localeOf(lang), '--backend', engine.model,
          ...TRANSCRIBE_TERMS.flatMap((t) => ['--hint', t]),
        ]));
      } catch (err) {
        const msg = appleError(err);
        // 资源没装、权限没给、系统不支持 —— 这三种是「本机引擎不在」，不是「这次转坏了」
        if (msg && ['assets', 'denied', 'unsupported'].includes(appleCode(err) ?? '')) {
          throw new NoLocalEngine(msg, '');
        }
        throw new Error(msg ?? `系统语音识别失败：${(err as Error).message}`);
      }
      const segments = parseAppleOutput(stdout);
      const text = segments.map((s) => s.text).join('\n');
      if (!text) throw new Error('转写产出为空。检查音频是不是静音，或者录音的语言是不是中文。');
      return { text, segments, engine: engine.engine };
    }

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
  });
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
    const has = (opts.which ?? whichBin)('ffmpeg');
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
  /** 这段文字是在哪转的：apple-speech / whisper-cpp / faster-whisper / cloud:<接入点>。老记录是 null */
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
  /** 写进记录行的那个值：apple-speech / whisper-cpp / faster-whisper / cloud:<接入点 id> */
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
    // 存档里可能是 m4a 原件；切段和时间戳偏移都按 WAV 算，所以同样先临时转一份
    const key = (opts.readKey ?? readProviderKey)(entry.id);
    t = await withEngineWav(r.file, opts, (wav) => transcribeFileCloud(wav, entry, key, opts));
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
