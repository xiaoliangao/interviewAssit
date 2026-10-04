import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NoLocalEngine,
  TRANSCRIBE_TERMS,
  detectEngine,
  engineStatus,
  findAppleTool,
  importRecording,
  installSystemModel,
  isEngineWav,
  openDb,
  parseAfinfo,
  parseAppleOutput,
  parseFfprobe,
  probeApple,
  probeAudio,
  readTranscript,
  toEngineWav,
  transcribeFile,
  transcribeRecording,
  withEngineWav,
  type AppleProbe,
  type Db,
} from '@assit/core';

/**
 * 本机转写不要几个 GB（2026-10-04）：系统语音识别那条引擎、存原件转写时临时转 WAV。
 *
 * 系统识别的那个小工具（cv-transcribe）在这里一律是假的 —— 要么是注入的状态，
 * 要么是临时目录里一份打印固定 JSON 的 shell 脚本。测试不碰真机上的语音识别，
 * 也不依赖 apps/macos 有没有编过。
 */

/** 手写一份 WAV 头。默认 16kHz 单声道 16 位，和引擎要的一样 */
function wav(seconds = 1, sampleRate = 16_000, channels = 1): Buffer {
  const dataBytes = seconds * sampleRate * channels * 2;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(dataBytes, 40);
  return Buffer.concat([h, Buffer.alloc(dataBytes)]);
}

const probe = (over: Partial<AppleProbe> = {}): AppleProbe => ({
  bin: '/fake/cv-transcribe',
  macos: '27.0',
  backends: [
    { id: 'speech', state: 'downloadable' },
    { id: 'dictation', state: 'installed' },
    { id: 'legacy', state: 'installed' },
  ],
  ready: 'dictation',
  ...over,
});

const none = probe({
  backends: [
    { id: 'speech', state: 'downloadable' },
    { id: 'dictation', state: 'downloadable' },
    { id: 'legacy', state: 'unsupported' },
  ],
  ready: null,
});

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-te-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 引擎选择 ─────────────────────────────────────────────────────────────

describe('引擎选择：用户自己装的 whisper 优先，没有就用系统识别', () => {
  const ggml = () => {
    const m = path.join(dir, 'ggml-large-v3.bin');
    fs.writeFileSync(m, Buffer.alloc(2048));
    return m;
  };

  it('whisper.cpp 有模型 > faster-whisper > 系统识别', () => {
    const all = (b: string) => `/bin/${b}`;
    expect(detectEngine({ ASSIT_WHISPER_MODEL: ggml() }, all, () => probe())?.engine).toBe('whisper-cpp');
    const noCli = (b: string) => (b === 'faster-whisper' ? '/bin/fw' : null);
    expect(detectEngine({}, noCli, () => probe())?.engine).toBe('faster-whisper');
    const e = detectEngine({}, () => null, () => probe());
    expect(e).toEqual({ engine: 'apple-speech', bin: '/fake/cv-transcribe', model: 'dictation' });
  });

  it('系统识别要 ready 才算：资源都没下、工具不在，都是没有引擎', () => {
    expect(detectEngine({}, () => null, () => none)).toBeNull();
    expect(detectEngine({}, () => null, () => null)).toBeNull();
  });

  it('系统识别的显示名、占用空间；长音频模型可下载时只说「可以下」，不说「更准」', () => {
    const st = engineStatus({}, () => null, () => probe());
    expect(st.label).toBe('系统语音识别 · 听写模型');
    expect(st.space).toBe('由系统管理，不占用应用空间');
    expect(st.canInstallSystemModel).toBe(true);
    expect(st.hint).toMatch(/可以下载/);
    expect(st.hint).not.toMatch(/更准/);

    const speech = engineStatus({}, () => null, () => probe({
      backends: [{ id: 'speech', state: 'installed' }], ready: 'speech',
    }));
    expect(speech.label).toBe('系统语音识别 · 长音频模型');
    expect(speech.canInstallSystemModel).toBe(false);
    expect(speech.hint).toBe('');
  });

  it('whisper.cpp 的占用是模型文件实际多大，不是写死的数', () => {
    const st = engineStatus({ ASSIT_WHISPER_MODEL: ggml() }, (b) => `/bin/${b}`, () => null);
    expect(st.space).toBe('模型 0MB');
    expect(st.canInstallSystemModel).toBe(false);
  });

  it('一条都用不了：先说系统那条卡在哪（下载 / 听写设置），whisper 垫后，不提云端', () => {
    const st = engineStatus({}, () => null, () => none);
    expect(st.engine).toBeNull();
    expect(st.hint).toMatch(/下载系统转写模型/);
    expect(st.hint).toMatch(/听写/);
    expect(st.hint.indexOf('听写')).toBeLessThan(st.hint.indexOf('whisper'));
    expect(st.hint).not.toContain('云端');

    const denied = engineStatus({}, () => null, () => probe({
      backends: [{ id: 'speech', state: 'unsupported' }, { id: 'legacy', state: 'denied' }], ready: null,
    }));
    expect(denied.hint).toMatch(/语音识别权限/);

    // 不在 macOS 上（没有那个工具）就只剩 whisper 的安装指引
    const linux = engineStatus({}, () => null, () => null);
    expect(linux.hint).toContain('large-v3');
    expect(linux.hint).not.toMatch(/系统设置/);
  });
});

describe('找那个小工具', () => {
  it('外壳指过来的路径优先；指了但不在就是不在，不悄悄换成别处的一份', () => {
    const bin = path.join(dir, 'cv-transcribe');
    fs.writeFileSync(bin, '');
    expect(findAppleTool({ ASSIT_TRANSCRIBE_BIN: bin }, fs.existsSync, () => '/elsewhere')).toBe(bin);
    expect(findAppleTool({ ASSIT_TRANSCRIBE_BIN: path.join(dir, 'nope') }, fs.existsSync, () => '/elsewhere')).toBeNull();
  });

  it('状态问不出来（工具崩了 / 输出不是 JSON）就当没有，不抛', () => {
    expect(probeApple('/fake', () => { throw new Error('boom'); })).toBeNull();
    expect(probeApple('/fake', () => 'not json')).toBeNull();
    expect(probeApple(null)).toBeNull();
    const p = probeApple('/fake', () => JSON.stringify({ macos: '27.0', backends: probe().backends, ready: 'dictation' }));
    expect(p?.ready).toBe('dictation');
    expect(p?.bin).toBe('/fake');
  });
});

// ── 输出解析 ─────────────────────────────────────────────────────────────

describe('系统识别的输出', () => {
  it('一行 JSON，段带起止秒数；空段和坏时间戳丢掉', () => {
    const out = '[进度]\n' + JSON.stringify({
      backend: 'dictation', locale: 'zh-CN',
      segments: [
        { start: 0, end: 3.9, text: '你好，先简单介绍一下你最近做的项目吧' },
        { start: 5.85, end: 18.42, text: ' 好的，我最近在做一个订单系统的缓存改造 ' },
        { start: 19, end: 19.5, text: '   ' },
        { start: null, end: 20, text: '坏的' },
      ],
    });
    expect(parseAppleOutput(out)).toEqual([
      { startSec: 0, endSec: 3.9, text: '你好，先简单介绍一下你最近做的项目吧' },
      { startSec: 5.85, endSec: 18.42, text: '好的，我最近在做一个订单系统的缓存改造' },
    ]);
  });

  it('没有 segments 字段就是失败，不当成「转出了零段」', () => {
    expect(() => parseAppleOutput('{"error":{"code":"assets","message":"x"}}')).toThrow();
  });
});

// ── 真起一个假的可执行文件 ──────────────────────────────────────────────

describe('经子进程调用系统识别（假工具）', () => {
  /** 一份 shell 脚本：把收到的参数记下来，按 mode 打印成功或失败 */
  function fakeTool(stdout: string, code = 0): { bin: string; argsFile: string } {
    const bin = path.join(dir, 'cv-transcribe');
    const argsFile = path.join(dir, 'args.txt');
    const body = stdout.replace(/'/g, `'\\''`);
    fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\necho '${body}'\nexit ${code}\n`);
    fs.chmodSync(bin, 0o755);
    return { bin, argsFile };
  }

  it('传文件、zh-CN、指定的那个后端和偏置词表；段落成 Transcript', async () => {
    const { bin, argsFile } = fakeTool(JSON.stringify({
      backend: 'dictation', locale: 'zh-CN',
      segments: [{ start: 0.5, end: 2, text: '缓存和数据库的一致性，你是怎么保证的？' }],
    }));
    const audio = path.join(dir, 'a.wav');
    fs.writeFileSync(audio, wav());
    const t = await transcribeFile(audio, { engine: { engine: 'apple-speech', bin, model: 'dictation' } });
    expect(t.engine).toBe('apple-speech');
    expect(t.segments).toEqual([{ startSec: 0.5, endSec: 2, text: '缓存和数据库的一致性，你是怎么保证的？' }]);

    const args = fs.readFileSync(argsFile, 'utf8').trim().split('\n');
    expect(args.slice(0, 2)).toEqual(['transcribe', audio]);
    expect(args[args.indexOf('--locale') + 1]).toBe('zh-CN');
    expect(args[args.indexOf('--backend') + 1]).toBe('dictation');
    expect(args.filter((a, i) => args[i - 1] === '--hint')).toEqual(TRANSCRIBE_TERMS);
  });

  it('资源没装 / 没权限：是 NoLocalEngine，话原样往上递，不提云端', async () => {
    const msg = '系统的中文转写资源还没下载。';
    const { bin } = fakeTool(JSON.stringify({ error: { code: 'assets', message: msg } }), 3);
    const audio = path.join(dir, 'a.wav');
    fs.writeFileSync(audio, wav());
    const err = await transcribeFile(audio, { engine: { engine: 'apple-speech', bin, model: 'dictation' } })
      .catch((e: Error) => e);
    expect(err).toBeInstanceOf(NoLocalEngine);
    expect((err as Error).message).toContain(msg);
    expect((err as Error).message).not.toContain('云端');
  });

  it('识别中途坏了：普通错误（不是「没有引擎」），带上工具的原话', async () => {
    const { bin } = fakeTool(JSON.stringify({ error: { code: 'recognition', message: '识别中途失败：x' } }), 6);
    const audio = path.join(dir, 'a.wav');
    fs.writeFileSync(audio, wav());
    const err = await transcribeFile(audio, { engine: { engine: 'apple-speech', bin, model: 'dictation' } })
      .catch((e: Error) => e);
    expect(err).not.toBeInstanceOf(NoLocalEngine);
    expect((err as Error).message).toContain('识别中途失败');
  });

  it('下载系统模型只跑 install 这一个命令；失败时把工具的原话递上来', async () => {
    const ok = fakeTool('{"installed":true}');
    await installSystemModel({ bin: ok.bin });
    expect(fs.readFileSync(ok.argsFile, 'utf8').trim().split('\n')).toEqual(['install', '--locale', 'zh-CN']);

    const bad = fakeTool(JSON.stringify({ error: { code: 'assets', message: '系统没能下载转写资源：断网' } }), 3);
    await expect(installSystemModel({ bin: bad.bin })).rejects.toThrow(/断网/);
    await expect(installSystemModel({ bin: null })).rejects.toThrow(/macOS/);
  });
});

// ── 格式：存原件，转写时临时转 WAV ─────────────────────────────────────

describe('交给引擎之前转成 16kHz 单声道 WAV', () => {
  it('已经是 16k 单声道就原样给，不转', async () => {
    const f = path.join(dir, 'ok.wav');
    fs.writeFileSync(f, wav());
    let converted = 0;
    const got = await withEngineWav(f, { toWav: () => { converted += 1; } }, async (p) => p);
    expect(got).toBe(f);
    expect(converted).toBe(0);
  });

  it('m4a、44.1k 双声道 WAV 都临时转一份；转完那份活不过这一次', async () => {
    for (const [name, buf] of [['a.m4a', Buffer.from('假 m4a')], ['b.wav', wav(1, 44_100, 2)]] as const) {
      const f = path.join(dir, name);
      fs.writeFileSync(f, buf);
      let seen = '';
      await withEngineWav(f, { toWav: (_s, d) => fs.writeFileSync(d, wav()) }, async (p) => {
        seen = p;
        expect(p).not.toBe(f);
        expect(isEngineWav(fs.readFileSync(p))).toBe(true);
      });
      expect(fs.existsSync(seen)).toBe(false);
    }
  });

  it('转写出错也删掉那份临时文件', async () => {
    const f = path.join(dir, 'a.m4a');
    fs.writeFileSync(f, 'x');
    let seen = '';
    await expect(withEngineWav(f, { toWav: (_s, d) => fs.writeFileSync(d, wav()) }, async (p) => {
      seen = p;
      throw new Error('引擎崩了');
    })).rejects.toThrow('引擎崩了');
    expect(fs.existsSync(seen)).toBe(false);
  });

  it('转换工具：ffmpeg 优先，macOS 上没有就用系统自带的 afconvert，都没有时说清楚', () => {
    const calls: string[] = [];
    const run = (bin: string, args: string[]) => { calls.push([bin, ...args].join(' ')); return ''; };
    toEngineWav('in.m4a', 'out.wav', { which: () => '/bin/ffmpeg', run, platform: 'darwin' });
    expect(calls[0]).toMatch(/^ffmpeg .*-ar 16000.*-ac 1|^ffmpeg .*-ac 1.*-ar 16000/);
    toEngineWav('in.m4a', 'out.wav', { which: () => null, run, platform: 'darwin' });
    if (fs.existsSync('/usr/bin/afconvert')) expect(calls[1]).toBe('/usr/bin/afconvert -f WAVE -d LEI16@16000 -c 1 in.m4a out.wav');
    expect(() => toEngineWav('in.m4a', 'out.wav', { which: () => null, run, platform: 'linux' })).toThrow(/ffmpeg/);
  });

  it('本机转写一份 m4a 原件：引擎拿到的是临时 WAV，记录行写 apple-speech', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-te-db-'));
    process.env.ASSIT_DATA_DIR = data;
    const db: Db = openDb();
    try {
      const src = path.join(dir, '一面.m4a');
      fs.writeFileSync(src, '假装这是 m4a');
      const rec = importRecording(db, {
        file: src, consentConfirmedAt: new Date().toISOString(),
        probe: () => ({ durationSec: 60, sampleRate: 48_000, channels: 1 }),
      });
      let handed = '';
      const r = await transcribeRecording(db, rec.id, {
        engine: { engine: 'apple-speech', bin: '/fake/cv-transcribe', model: 'dictation' },
        toWav: (_s, d) => fs.writeFileSync(d, wav()),
        runner: async (_bin, args) => {
          handed = args[1]!;
          return { stdout: JSON.stringify({ segments: [{ start: 0, end: 1, text: '你好' }] }), stderr: '' };
        },
      });
      expect(handed).not.toBe(rec.file);
      expect(handed.endsWith('.wav')).toBe(true);
      expect(r.via).toBe('apple-speech');
      expect(readTranscript(db, rec.id)?.via).toBe('apple-speech');
      // 存档里的还是原件
      expect(fs.readFileSync(rec.file, 'utf8')).toBe('假装这是 m4a');
    } finally {
      db.close();
      delete process.env.ASSIT_DATA_DIR;
      fs.rmSync(data, { recursive: true, force: true });
    }
  });
});

describe('探测非 WAV 的时长和采样率', () => {
  const AFINFO = `File:           /x/interview.m4a
File type ID:   m4af
Num Tracks:     1
----
Data format:     2 ch,  44100 Hz, aac  (0x00000000) 0 bits/channel, 0 bytes/packet, 1024 frames/packet, 0 bytes/frame
estimated duration: 1209.940998 sec
audio bytes: 295344`;
  const FFPROBE = JSON.stringify({ streams: [{ sample_rate: '48000', channels: 1 }], format: { duration: '54.998000' } });

  it('afinfo 和 ffprobe 两种输出都认得；认不出就是 null', () => {
    expect(parseAfinfo(AFINFO)).toEqual({ durationSec: 1209.940998, sampleRate: 44_100, channels: 2 });
    expect(parseFfprobe(FFPROBE)).toEqual({ durationSec: 54.998, sampleRate: 48_000, channels: 1 });
    expect(parseAfinfo('Fail: AudioFileOpenURL failed')).toBeNull();
    expect(parseFfprobe('{}')).toBeNull();
    expect(parseFfprobe('not json')).toBeNull();
  });

  it('有 ffprobe 用 ffprobe；它认不出再让 afinfo 试；不在 macOS 又没 ffprobe 就是 null', () => {
    const seen: string[] = [];
    const run = (bin: string) => {
      seen.push(bin);
      if (bin === 'ffprobe') throw new Error('不认识');
      return AFINFO;
    };
    expect(probeAudio('x.m4a', { which: () => '/bin/ffprobe', run, platform: 'darwin' })?.sampleRate).toBe(44_100);
    expect(seen).toEqual(['ffprobe', '/usr/bin/afinfo']);
    expect(probeAudio('x.m4a', { which: () => '/bin/ffprobe', run: () => FFPROBE, platform: 'darwin' })?.sampleRate)
      .toBe(48_000);
    expect(probeAudio('x.m4a', { which: () => null, run, platform: 'linux' })).toBeNull();
  });
});
