import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { readWavInfo } from './wav.js';

/**
 * 格式这件事（DESIGN §8.5）：**存原件，转写时才临时转成 WAV。**
 *
 * 以前导入时就把 m4a 转成 16kHz 单声道 WAV 存下来。那份 WAV 每小时约 115MB，
 * 而手机录的 m4a 每小时二三十 MB —— 存档大了四五倍，换来的只是「转写时省一次转换」。
 * 而那次转换在 macOS 上用系统自带的 afconvert，二十分钟的录音不到一秒。
 * 另一层理由是原件本身：采样率、声道都是当时的样子，将来换更好的引擎时拿到的是原始材料，
 * 不是被压成 16kHz 单声道之后的东西。
 *
 * 转换和探测都不引入音频库：WAV 头自己解析（wav.ts），其余交给本机已有的工具 ——
 * ffmpeg / ffprobe 装了就用；macOS 上没装也有系统自带的 afconvert / afinfo。
 */

export interface AudioProbe {
  durationSec: number;
  sampleRate: number;
  channels: number;
}

export interface ConvertDeps {
  /** 查一个命令在不在 PATH 上 */
  which?: (bin: string) => string | null;
  /** 跑一个命令拿 stdout。失败就抛 */
  run?: (bin: string, args: string[]) => string;
  platform?: NodeJS.Platform;
}

export function whichBin(bin: string): string | null {
  try {
    return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

function runBin(bin: string, args: string[]): string {
  return execFileSync(bin, args, { encoding: 'utf8', timeout: 10 * 60_000, stdio: ['ignore', 'pipe', 'ignore'] });
}

/** macOS 自带，不用装。绝对路径：PATH 被改过的环境里也找得到 */
const AFINFO = '/usr/bin/afinfo';
const AFCONVERT = '/usr/bin/afconvert';

/** `ffprobe -of json` 的输出 → 时长、采样率、声道。认不出就是 null */
export function parseFfprobe(out: string): AudioProbe | null {
  try {
    const j = JSON.parse(out) as {
      streams?: { sample_rate?: string | number; channels?: number }[];
      format?: { duration?: string | number };
    };
    const s = j.streams?.[0];
    const sampleRate = Number(s?.sample_rate);
    const durationSec = Number(j.format?.duration);
    if (!s || !(sampleRate > 0) || !(durationSec >= 0)) return null;
    return { durationSec, sampleRate, channels: Number(s.channels) || 0 };
  } catch {
    return null;
  }
}

/** `afinfo` 的文本输出 → 时长、采样率、声道。两行就够：Data format 和 estimated duration */
export function parseAfinfo(out: string): AudioProbe | null {
  const fmt = /Data format:\s+(\d+)\s*ch,\s*([\d.]+)\s*Hz/.exec(out);
  const dur = /estimated duration:\s*([\d.]+)\s*sec/.exec(out);
  if (!fmt || !dur) return null;
  const sampleRate = Number(fmt[2]);
  if (!(sampleRate > 0)) return null;
  return { durationSec: Number(dur[1]), sampleRate, channels: Number(fmt[1]) };
}

/**
 * 读出一份非 WAV 录音的时长和采样率，不解码整份文件。
 *
 * 读不出来返回 null —— 调用方据此把它标成「格式读不了」，但**照样存档**。
 */
export function probeAudio(file: string, deps: ConvertDeps = {}): AudioProbe | null {
  const which = deps.which ?? whichBin;
  const run = deps.run ?? runBin;
  const platform = deps.platform ?? process.platform;
  if (which('ffprobe')) {
    try {
      const p = parseFfprobe(run('ffprobe', [
        '-v', 'error', '-select_streams', 'a:0',
        '-show_entries', 'stream=sample_rate,channels:format=duration', '-of', 'json', file,
      ]));
      if (p) return p;
    } catch {
      // ffprobe 认不出就再让 afinfo 试一次：两边支持的容器不完全一样
    }
  }
  if (platform === 'darwin') {
    try {
      return parseAfinfo(run(AFINFO, [file]));
    } catch {
      return null;
    }
  }
  return null;
}

/** 本机转写引擎吃的那种：16kHz、单声道、16 位 PCM */
export function isEngineWav(buf: Buffer): boolean {
  const info = readWavInfo(buf);
  return Boolean(info && info.format.sampleRate === 16_000 && info.format.channels === 1 && info.format.bitsPerSample === 16);
}

/**
 * 转成 16kHz 单声道 WAV。ffmpeg 优先；没有就用 macOS 自带的 afconvert。
 * 两个都没有时抛错，话说清楚 —— 这只挡转写，不挡存档。
 */
export function toEngineWav(src: string, dst: string, deps: ConvertDeps = {}): void {
  const which = deps.which ?? whichBin;
  const run = deps.run ?? runBin;
  const platform = deps.platform ?? process.platform;
  if (which('ffmpeg')) {
    run('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-i', src, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', dst]);
    return;
  }
  if (platform === 'darwin' && fs.existsSync(AFCONVERT)) {
    run(AFCONVERT, ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', src, dst]);
    return;
  }
  throw new Error('转写之前要先把这份录音转成 WAV，这台机器上没有能转换的工具。装上 ffmpeg 再试，或者自己导出一份 WAV 重新导入。');
}
