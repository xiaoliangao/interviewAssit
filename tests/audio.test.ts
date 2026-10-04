import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NoLocalEngine,
  TRANSCRIBE_PROMPT,
  deleteRecordingAudio,
  engineStatus,
  importRecording,
  saveProviderConfig,
  transcribeFileCloud,
  listRecordings,
  openDb,
  pruneRecordings,
  parseWhisperOutput,
  readTranscript,
  transcribeFile,
  transcribeRecording,
  setRecordingKeep,
  type Db,
} from '@assit/core';
import {
  DEFAULT_WAV_FORMAT,
  readWavInfo,
  wavDurationSec,
  type WavFormat,
} from '../packages/core/src/audio/wav.js';

/**
 * 造一份真的 WAV。
 *
 * 刻意手写这些字节，而不是调 core 里的某个写头函数 —— 解析器和生成器
 * 共用一份偏移量的话，两边一起错就测不出来。这里的常数是照 RIFF 规范写的。
 */
function wav(
  dataBytes: number,
  fmt: WavFormat = DEFAULT_WAV_FORMAT,
  opts: { extraChunk?: boolean; declaredDataBytes?: number } = {},
): Buffer {
  const blockAlign = (fmt.channels * fmt.bitsPerSample) / 8;
  // 有些录音笔会在 fmt 和 data 之间塞一个 LIST 块
  const extra = opts.extraChunk ? Buffer.concat([
    Buffer.from('LIST', 'ascii'),
    (() => { const b = Buffer.alloc(4); b.writeUInt32LE(10); return b; })(),
    Buffer.alloc(10, 0x20),
  ]) : Buffer.alloc(0);

  const head = Buffer.alloc(36);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(36 + extra.length + dataBytes, 4);
  head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(fmt.channels, 22);
  head.writeUInt32LE(fmt.sampleRate, 24);
  head.writeUInt32LE(fmt.sampleRate * blockAlign, 28);
  head.writeUInt16LE(blockAlign, 32);
  head.writeUInt16LE(fmt.bitsPerSample, 34);

  const dataHead = Buffer.alloc(8);
  dataHead.write('data', 0, 'ascii');
  dataHead.writeUInt32LE(opts.declaredDataBytes ?? dataBytes, 4);

  const body = Buffer.alloc(dataBytes);
  for (let i = 0; i + 1 < dataBytes; i += 2) body.writeInt16LE(((i * 37) % 2000) - 1000, i);
  return Buffer.concat([head, extra, dataHead, body]);
}

describe('读 WAV：别处录的文件，头得看得懂', () => {
  it('标准 16kHz 单声道 PCM16', () => {
    const info = readWavInfo(wav(32_000));
    expect(info).not.toBeNull();
    expect(info!.format).toEqual({ sampleRate: 16_000, channels: 1, bitsPerSample: 16 });
    expect(info!.dataBytes).toBe(32_000);
    expect(info!.durationSec).toBe(1);
  });

  it('立体声 / 44.1kHz 的时长按实际格式算', () => {
    const fmt = { sampleRate: 44_100, channels: 2, bitsPerSample: 16 };
    const info = readWavInfo(wav(44_100 * 4, fmt));
    expect(info!.durationSec).toBe(1);
  });

  // 这条锁的是「逐块走」而不是「按 44 字节硬读」：录音笔常在 fmt 和 data
  // 之间塞一个 LIST 块，硬读会把块头当成音频，算出来的时长偏长
  it('fmt 和 data 之间塞了别的块也不会把块头当成音频', () => {
    const info = readWavInfo(wav(32_000, DEFAULT_WAV_FORMAT, { extraChunk: true }));
    expect(info!.dataBytes).toBe(32_000);
    expect(info!.durationSec).toBe(1);
  });

  // 录到一半断电的文件：头里写着 10 秒，实际只有 1 秒
  it('头里写的长度比文件实际大时取小的那个', () => {
    const info = readWavInfo(wav(32_000, DEFAULT_WAV_FORMAT, { declaredDataBytes: 320_000 }));
    expect(info!.dataBytes).toBe(32_000);
  });

  it('不是 WAV 就返回 null，不抛错 —— 那是正常分支', () => {
    expect(readWavInfo(Buffer.from('这不是音频'))).toBeNull();
    expect(readWavInfo(Buffer.alloc(0))).toBeNull();
    // m4a 的头是 ftyp，不是 RIFF
    expect(readWavInfo(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypM4A ', 'ascii')]))).toBeNull();
  });

  it('时长按字节算，0 不除零', () => {
    expect(wavDurationSec(DEFAULT_WAV_FORMAT, 32_000)).toBe(1);
    expect(wavDurationSec(DEFAULT_WAV_FORMAT, 0)).toBe(0);
    expect(wavDurationSec({ sampleRate: 0, channels: 1, bitsPerSample: 16 }, 100)).toBe(0);
  });
});

// ── 导入：这个工具不录音，只处理你自己录好的文件 ──────────────────────────

describe('导入录音', () => {
  let dataDir: string;
  let src: string;
  let db: Db;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-rec-'));
    src = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-src-'));
    process.env.ASSIT_DATA_DIR = dataDir;
    db = openDb();
  });
  afterEach(() => {
    db.close();
    delete process.env.ASSIT_DATA_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(src, { recursive: true, force: true });
  });

  const consent = () => new Date().toISOString();
  // WAV 走不到探测；非 WAV 的用例各自注入。默认的那个会去跑本机的 ffprobe / afinfo
  const noProbe = () => null;

  function file(name: string, buf: Buffer): string {
    const p = path.join(src, name);
    fs.writeFileSync(p, buf);
    return p;
  }

  it('没有确认时间戳就不许入库', () => {
    expect(() =>
      importRecording(db, { file: file('a.wav', wav(32_000)), consentConfirmedAt: '' }),
    ).toThrow(/确认/);
  });

  it('文件不存在、空文件、目录，都要明确报错而不是留个空行', () => {
    expect(() => importRecording(db, { file: path.join(src, '没有这个.wav'), consentConfirmedAt: consent() }))
      .toThrow(/找不到/);
    expect(() => importRecording(db, { file: file('empty.wav', Buffer.alloc(0)), consentConfirmedAt: consent() }))
      .toThrow(/可用的音频/);
    expect(() => importRecording(db, { file: src, consentConfirmedAt: consent() }))
      .toThrow(/可用的音频/);
  });

  it('WAV 直接进内容寻址存档，时长和采样率解析出来，原文件不动', () => {
    const p = file('一面.wav', wav(32_000 * 3));
    const r = importRecording(db, { file: p, consentConfirmedAt: consent(), probe: noProbe });

    expect(r.durationSec).toBeCloseTo(3, 2);
    expect(r.needsConversion).toBe(false);
    expect(fs.existsSync(r.file)).toBe(true);
    expect(r.file).toContain('artifacts');
    // 原文件是你的，不许动
    expect(fs.existsSync(p)).toBe(true);

    const rows = listRecordings(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toBe('一面');        // 不填名字就用文件名
    expect(rows[0]!.sources).toBe('imported');
    expect(rows[0]!.status).toBe('stopped');
    expect(rows[0]!.needsConversion).toBe(false);
  });

  // 存档和转写是两件事：读不出格式不该连存档一起挡掉 ——
  // 三个月后再装 ffmpeg 也来得及，但那份录音只有现在能拿到
  it('非 WAV 又读不出格式：照样存档，但明说转写用不了', () => {
    const r = importRecording(db, {
      file: file('二面.m4a', Buffer.from('假装这是 m4a 的字节')),
      consentConfirmedAt: consent(),
      probe: noProbe,
    });
    expect(r.needsConversion).toBe(true);
    expect(r.note).toMatch(/ffmpeg/);
    expect(fs.existsSync(r.file)).toBe(true);

    const row = listRecordings(db)[0]!;
    expect(row.needsConversion).toBe(true);
    // 采样率解析不出来就是 0，不拿 16000 冒充
    expect(row.durationSec).toBe(0);
  });

  // 2026-10-04 起存原件：以前转成 16kHz WAV 再存，每小时 115MB；m4a 原件二三十 MB
  it('非 WAV 存的是原件：字节不变、后缀跟着原件，时长和采样率从探测来', () => {
    const original = Buffer.from('假装这是 mp3 的字节');
    const r = importRecording(db, {
      file: file('三面.mp3', original),
      consentConfirmedAt: consent(),
      probe: () => ({ durationSec: 1820.5, sampleRate: 44_100, channels: 2 }),
    });
    expect(r.needsConversion).toBe(false);
    expect(r.durationSec).toBeCloseTo(1820.5, 1);
    expect(r.bytes).toBe(original.length);
    expect(fs.readFileSync(r.file)).toEqual(original);
    // 存成 .wav 的 mp3 谁都读不了：转写时要靠后缀认格式
    expect(path.basename(r.file)).toBe('interview.mp3');
    expect(r.note).toBeNull();

    const row = db.prepare('SELECT sample_rate FROM interview_recordings WHERE id=?').get(r.id) as any;
    // 记的是原件的采样率，不是转写时要转成的 16k
    expect(row.sample_rate).toBe(44_100);
    expect(listRecordings(db)[0]!.needsConversion).toBe(false);
  });

  it('同一份文件导两次指向同一份存档', () => {
    const p = file('同一场.wav', wav(32_000));
    const a = importRecording(db, { file: p, consentConfirmedAt: consent(), probe: noProbe });
    const b = importRecording(db, { file: p, consentConfirmedAt: consent(), probe: noProbe });
    expect(b.sha256).toBe(a.sha256);
    expect(b.deduped).toBe(true);
    // 存档去重了，但这是两次导入 —— 两行都在
    expect(listRecordings(db)).toHaveLength(2);
  });

  it('删音频保留记录行', () => {
    const r = importRecording(db, {
      file: file('一面.wav', wav(32_000)), consentConfirmedAt: consent(), probe: noProbe,
    });
    expect(deleteRecordingAudio(db, r.id)).toBe(true);
    expect(fs.existsSync(r.file)).toBe(false);

    const row = listRecordings(db)[0]!;
    expect(row.status).toBe('purged');
    expect(row.file).toBeNull();
    // 「哪天、哪个岗位、多久」还在 —— 那才是复盘要的
    expect(row.label).toBe('一面');
    expect(row.durationSec).toBeCloseTo(1, 2);
  });

  it('过期清理跳过标了保留的', () => {
    const keep = importRecording(db, {
      file: file('要留的.wav', wav(32_000)), consentConfirmedAt: consent(), probe: noProbe,
    });
    const drop = importRecording(db, {
      file: file('可删的.wav', wav(64_000)), consentConfirmedAt: consent(), probe: noProbe,
    });
    setRecordingKeep(db, keep.id, true);

    const later = new Date(Date.now() + 400 * 86_400_000);
    const r = pruneRecordings(db, later);
    expect(r.purged).toEqual([drop.id]);
    expect(r.keptByFlag).toBe(1);
    expect(fs.existsSync(keep.file)).toBe(true);
    expect(fs.existsSync(drop.file)).toBe(false);
  });
});

// ── 本地转写 ──────────────────────────────────────────────────────────────

describe('转写：默认本机，云端要逐次选', () => {
  let d2: string;
  let src2: string;
  let db2: Db;
  beforeEach(() => {
    d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-tr-'));
    src2 = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-trsrc-'));
    process.env.ASSIT_DATA_DIR = d2;
    db2 = openDb();
  });
  afterEach(() => {
    db2.close();
    delete process.env.ASSIT_DATA_DIR;
    fs.rmSync(d2, { recursive: true, force: true });
    fs.rmSync(src2, { recursive: true, force: true });
  });

  const engine = { engine: 'whisper-cpp' as const, bin: '/fake/whisper', model: '/fake/m.bin' };
  const WHISPER_OUT = `
[00:00:00.000 --> 00:00:03.500]   请你介绍一下这个项目
[00:00:03.500 --> 00:00:09.120]   这个项目是做库存扣减的
[00:00:09.120 --> 00:00:09.500]
`;

  function imported(): string {
    const p = path.join(src2, '一面.wav');
    fs.writeFileSync(p, wav(32_000));
    return importRecording(db2, {
      file: p, consentConfirmedAt: new Date().toISOString(), probe: () => null,
    }).id;
  }

  it('解析带时间戳的逐行输出', () => {
    const segs = parseWhisperOutput(WHISPER_OUT);
    expect(segs).toHaveLength(2); // 空文本那行被丢掉
    expect(segs[0]).toEqual({ startSec: 0, endSec: 3.5, text: '请你介绍一下这个项目' });
    expect(segs[1]!.startSec).toBeCloseTo(3.5, 3);
  });

  it('找不到本地引擎时明说怎么装，而且不把云端当成本机的替代品推给你', async () => {
    const err = await transcribeFile('/tmp/x.wav', { detect: () => null, runner: async () => ({ stdout: '', stderr: '' }) })
      .catch((e: Error) => e);
    expect(err).toBeInstanceOf(NoLocalEngine);
    expect((err as Error).message).toMatch(/本地转写引擎/);
    expect((err as Error).message).toContain('large-v3');
    expect((err as Error).message).not.toContain('云端');
  });

  // ── 云端转写（2026-09-30）：逐接入点声明 + 逐次确认，永远不是兜底 ──

  const cloudEntry = (over: Record<string, unknown> = {}) => ({
    id: 'deepseek', label: '深度求索', protocol: 'openai' as const,
    base_url: 'https://api.example.com', model: 'chat', enabled: true,
    accepts_private: false, accepts_recordings: true, audio_model: 'whisper-1', ...over,
  });

  /** 记下每一次请求。测试不打网 */
  function fakeFetch(body: unknown = {
    text: '请你介绍一下这个项目\n这个项目是做库存扣减的',
    segments: [
      { start: 0, end: 3.5, text: ' 请你介绍一下这个项目' },
      { start: 3.5, end: 9.1, text: ' 这个项目是做库存扣减的' },
    ],
  }) {
    const calls: { url: string; init: RequestInit }[] = [];
    const impl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    return { calls, impl };
  }

  it('没有本机引擎、也没指定云端时抛 NoLocalEngine —— 不会自己去找一个声明过的接入点', async () => {
    // 配置里明明有一个可以转写录音的接入点，也有 key：兜底需要的条件全齐了
    saveProviderConfig({ version: 1, providers: [cloudEntry()] });
    const f = fakeFetch();
    const id = imported();
    await expect(transcribeRecording(db2, id, {
      detect: () => null, fetchImpl: f.impl, readKey: () => 'sk-test',
    })).rejects.toBeInstanceOf(NoLocalEngine);
    expect(f.calls).toHaveLength(0);
    expect(readTranscript(db2, id)).toBeNull();
  });

  it('指定的接入点没声明可以处理录音 → 拒绝，并指向设置页那一栏', async () => {
    saveProviderConfig({ version: 1, providers: [cloudEntry({ accepts_recordings: false })] });
    const f = fakeFetch();
    await expect(transcribeRecording(db2, imported(), {
      via: { cloud: 'deepseek' }, fetchImpl: f.impl, readKey: () => 'sk-test',
    })).rejects.toThrow(/设置/);
    expect(f.calls).toHaveLength(0);
  });

  it('声明了但没填转写模型，同样拒绝；Anthropic 协议没有转写接口', async () => {
    saveProviderConfig({ version: 1, providers: [
      cloudEntry({ audio_model: undefined }),
      cloudEntry({ id: 'claude', protocol: 'anthropic' }),
    ] });
    const f = fakeFetch();
    await expect(transcribeRecording(db2, imported(), { via: { cloud: 'deepseek' }, fetchImpl: f.impl, readKey: () => null }))
      .rejects.toThrow(/模型名/);
    await expect(transcribeRecording(db2, imported(), { via: { cloud: 'claude' }, fetchImpl: f.impl, readKey: () => null }))
      .rejects.toThrow(/Anthropic/);
    expect(f.calls).toHaveLength(0);
  });

  it('云端：打到 /audio/transcriptions，带模型、zh、初始提示；分段落成 artifact，记下走的是哪个接入点', async () => {
    saveProviderConfig({ version: 1, providers: [cloudEntry()] });
    const f = fakeFetch();
    const id = imported();
    const r = await transcribeRecording(db2, id, {
      via: { cloud: 'deepseek' }, fetchImpl: f.impl, readKey: () => 'sk-test',
    });

    expect(f.calls).toHaveLength(1);
    const { url, init } = f.calls[0]!;
    expect(url).toBe('https://api.example.com/v1/audio/transcriptions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    const form = init.body as FormData;
    expect(form.get('model')).toBe('whisper-1');
    expect(form.get('language')).toBe('zh');
    expect(form.get('prompt')).toBe(TRANSCRIBE_PROMPT);
    expect(form.get('response_format')).toBe('verbose_json');
    expect(form.get('file')).toBeInstanceOf(Blob);

    expect(r.engine).toBe('cloud');
    expect(r.via).toBe('cloud:deepseek');
    const t = readTranscript(db2, id)!;
    expect(t.segments).toHaveLength(2);
    expect(t.segments[1]).toEqual({ startSec: 3.5, endSec: 9.1, text: '这个项目是做库存扣减的' });
    expect(t.via).toBe('cloud:deepseek');
    const row = db2.prepare('SELECT transcribed_via FROM interview_recordings WHERE id=?').get(id) as any;
    expect(row.transcribed_via).toBe('cloud:deepseek');
    // 不经 complete() 路由，但照样记账：花了谁的钱、把 nda 级的东西发给了谁
    const usage = db2.prepare("SELECT provider, model, visibility FROM model_usage WHERE task='transcribe'").all();
    expect(usage).toEqual([{ provider: 'api:deepseek', model: 'whisper-1', visibility: 'nda' }]);
  });

  it('云端响应没有 segments 时只留整段文本，如实表达「没有分段」', async () => {
    saveProviderConfig({ version: 1, providers: [cloudEntry()] });
    const f = fakeFetch({ text: '一整段没有时间戳的文字' });
    const id = imported();
    const r = await transcribeRecording(db2, id, { via: { cloud: 'deepseek' }, fetchImpl: f.impl, readKey: () => null });
    expect(r.segments).toBe(0);
    expect(readTranscript(db2, id)!.text).toBe('一整段没有时间戳的文字');
  });

  it('超过 25MB：没有 ffmpeg 就明说，不截断；有就切段转，时间戳加上偏移拼回', async () => {
    const big = path.join(src2, 'big.wav');
    fs.writeFileSync(big, wav(64_000)); // 2 秒
    const f = fakeFetch({ text: '一段', segments: [{ start: 0.5, end: 1, text: '一段' }] });
    const e = cloudEntry();

    await expect(transcribeFileCloud(big, e, null, { fetchImpl: f.impl, maxBytes: 1000, which: () => null }))
      .rejects.toThrow(/25 MB.*ffmpeg/);
    expect(f.calls).toHaveLength(0);

    // 注入切段：切成两份各 1 秒的 WAV
    const t = await transcribeFileCloud(big, e, null, {
      fetchImpl: f.impl, maxBytes: 1000,
      split: (_src, out) => {
        const a = path.join(out, 'part000.wav');
        const b = path.join(out, 'part001.wav');
        fs.writeFileSync(a, wav(32_000));
        fs.writeFileSync(b, wav(32_000));
        return [a, b];
      },
    });
    expect(f.calls).toHaveLength(2);
    expect(t.segments.map((x) => x.startSec)).toEqual([0.5, 1.5]);
  });

  it('本机转写成功后记下是哪个引擎转的', async () => {
    const id = imported();
    const r = await transcribeRecording(db2, id, { engine, runner: async () => ({ stdout: WHISPER_OUT, stderr: '' }) });
    expect(r.via).toBe('whisper-cpp');
    const row = db2.prepare('SELECT transcribed_via FROM interview_recordings WHERE id=?').get(id) as any;
    expect(row.transcribed_via).toBe('whisper-cpp');
  });

  it('中文的两个老毛病靠初始提示压：whisper.cpp 带 --prompt，faster-whisper 带 --initial_prompt 和 --vad_filter', async () => {
    fs.writeFileSync(path.join(d2, 'c.wav'), wav(32_000));
    const seen: string[][] = [];
    const runner = async (_bin: string, args: string[]) => {
      seen.push(args);
      return { stdout: WHISPER_OUT, stderr: '' };
    };
    await transcribeFile(path.join(d2, 'c.wav'), { engine, runner });
    await transcribeFile(path.join(d2, 'c.wav'), {
      engine: { engine: 'faster-whisper', bin: '/fake/fw', model: 'large-v3' }, runner,
    });
    const [cpp, fw] = seen;
    expect(cpp![cpp!.indexOf('--prompt') + 1]).toBe(TRANSCRIBE_PROMPT);
    expect(fw![fw!.indexOf('--initial_prompt') + 1]).toBe(TRANSCRIBE_PROMPT);
    expect(fw![fw!.indexOf('--vad_filter') + 1]).toBe('True');
  });

  it('引擎状态：PATH 里什么都没有时 engine 为空，hint 是安装指引且不提云端', () => {
    const st = engineStatus({}, () => null, () => null);
    expect(st.engine).toBeNull();
    expect(st.label).toBeNull();
    expect(st.hint).toMatch(/本地转写引擎/);
    expect(st.hint).not.toContain('云端');
  });

  it('引擎状态：faster-whisper 默认 large-v3，显示名不带路径', () => {
    const st = engineStatus({}, (b) => (b === 'whisper-ctranslate2' ? '/opt/bin/whisper-ctranslate2' : null), () => null);
    expect(st.engine?.model).toBe('large-v3');
    expect(st.label).toBe('faster-whisper · large-v3');
    expect(st.hint).toBe('');
    const medium = engineStatus({ ASSIT_WHISPER_MODEL: 'medium' }, (b) => (b === 'faster-whisper' ? '/x/fw' : null), () => null);
    expect(medium.hint).toContain('large-v3');
  });

  it('转写结果存成 artifact，并挂回录音行', async () => {
    const id = imported();
    const r = await transcribeRecording(db2, id, {
      engine,
      runner: async () => ({ stdout: WHISPER_OUT, stderr: '' }),
    });
    expect(r.segments).toBe(2);
    expect(r.chars).toBeGreaterThan(0);

    const row = db2.prepare('SELECT transcript_sha256 FROM interview_recordings WHERE id=?').get(id) as any;
    expect(row.transcript_sha256).toBe(r.sha256);
  });

  // 音频 30 天后自动删，转写留着 —— 复盘看的正是这份文字
  it('音频删了之后转写文本还读得回来', async () => {
    const id = imported();
    await transcribeRecording(db2, id, {
      engine, runner: async () => ({ stdout: WHISPER_OUT, stderr: '' }),
    });
    deleteRecordingAudio(db2, id);

    const t = readTranscript(db2, id);
    expect(t!.text).toContain('库存扣减');
    expect(t!.segments).toHaveLength(2);
  });

  it('没转写过的读回来是 null，不是空字符串', () => {
    expect(readTranscript(db2, imported())).toBeNull();
  });

  it('音频已被过期清理掉时报清楚，而不是转出一段空白', async () => {
    const id = imported();
    deleteRecordingAudio(db2, id);
    await expect(transcribeRecording(db2, id, { engine })).rejects.toThrow(/音频文件已删除/);
  });

  it('引擎产出空内容要显式失败', async () => {
    await expect(
      transcribeFile(path.join(d2, 'a.wav'), { engine, runner: async () => ({ stdout: '  ', stderr: '' }) }),
    ).rejects.toThrow(/音频文件不存在/);
    fs.writeFileSync(path.join(d2, 'a.wav'), wav(32_000));
    await expect(
      transcribeFile(path.join(d2, 'a.wav'), { engine, runner: async () => ({ stdout: '  ', stderr: '' }) }),
    ).rejects.toThrow(/结果为空/);
  });

  it('认不出时间戳就退回整段文本，但如实报告「没有分段」', async () => {
    fs.writeFileSync(path.join(d2, 'b.wav'), wav(32_000));
    const t = await transcribeFile(path.join(d2, 'b.wav'), {
      engine, runner: async () => ({ stdout: '一整段没有时间戳的文字', stderr: '' }),
    });
    expect(t.text).toBe('一整段没有时间戳的文字');
    expect(t.segments).toHaveLength(0);
  });
});
