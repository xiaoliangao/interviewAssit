import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deleteRecordingAudio,
  importRecording,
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
  const noFfmpeg = () => null;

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
    const r = importRecording(db, { file: p, consentConfirmedAt: consent(), which: noFfmpeg });

    expect(r.durationSec).toBeCloseTo(3, 2);
    expect(r.needsConversion).toBe(false);
    expect(r.transcodedFrom).toBeNull();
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

  // 存档和转写是两件事：没有 ffmpeg 不该连存档一起挡掉 ——
  // 三个月后再装 ffmpeg 也来得及，但那份录音只有现在能拿到
  it('非 WAV 又没有 ffmpeg：照样存档，但明说转写引擎读不了', () => {
    const r = importRecording(db, {
      file: file('二面.m4a', Buffer.from('假装这是 m4a 的字节')),
      consentConfirmedAt: consent(),
      which: noFfmpeg,
    });
    expect(r.needsConversion).toBe(true);
    expect(r.note).toMatch(/ffmpeg|WAV/);
    expect(fs.existsSync(r.file)).toBe(true);

    const row = listRecordings(db)[0]!;
    expect(row.needsConversion).toBe(true);
    // 采样率解析不出来就是 0，不拿 16000 冒充
    expect(row.durationSec).toBe(0);
  });

  it('有 ffmpeg 时转成 WAV 再存，并记下是从什么转来的', () => {
    const converted = wav(32_000 * 2);
    const r = importRecording(db, {
      file: file('三面.mp3', Buffer.from('假装这是 mp3')),
      consentConfirmedAt: consent(),
      which: () => '/usr/bin/ffmpeg',
      transcode: (_src, dst) => fs.writeFileSync(dst, converted),
    });
    expect(r.transcodedFrom).toBe('.mp3');
    expect(r.needsConversion).toBe(false);
    expect(r.durationSec).toBeCloseTo(2, 2);
    expect(fs.readFileSync(r.file).length).toBe(converted.length);
  });

  // 转码失败不该把存档一起赔进去
  it('ffmpeg 转码失败时退回存原文件，并标成读不了', () => {
    const r = importRecording(db, {
      file: file('四面.mp3', Buffer.from('假装这是 mp3')),
      consentConfirmedAt: consent(),
      which: () => '/usr/bin/ffmpeg',
      transcode: () => { throw new Error('ffmpeg 挂了'); },
    });
    expect(r.needsConversion).toBe(true);
    expect(fs.existsSync(r.file)).toBe(true);
  });

  it('同一份文件导两次指向同一份存档', () => {
    const p = file('同一场.wav', wav(32_000));
    const a = importRecording(db, { file: p, consentConfirmedAt: consent(), which: noFfmpeg });
    const b = importRecording(db, { file: p, consentConfirmedAt: consent(), which: noFfmpeg });
    expect(b.sha256).toBe(a.sha256);
    expect(b.deduped).toBe(true);
    // 存档去重了，但这是两次导入 —— 两行都在
    expect(listRecordings(db)).toHaveLength(2);
  });

  it('删音频保留记录行', () => {
    const r = importRecording(db, {
      file: file('一面.wav', wav(32_000)), consentConfirmedAt: consent(), which: noFfmpeg,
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
      file: file('要留的.wav', wav(32_000)), consentConfirmedAt: consent(), which: noFfmpeg,
    });
    const drop = importRecording(db, {
      file: file('可删的.wav', wav(64_000)), consentConfirmedAt: consent(), which: noFfmpeg,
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

describe('转写：音频不出本机，没有例外', () => {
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
      file: p, consentConfirmedAt: new Date().toISOString(), which: () => null,
    }).id;
  }

  it('解析带时间戳的逐行输出', () => {
    const segs = parseWhisperOutput(WHISPER_OUT);
    expect(segs).toHaveLength(2); // 空文本那行被丢掉
    expect(segs[0]).toEqual({ startSec: 0, endSec: 3.5, text: '请你介绍一下这个项目' });
    expect(segs[1]!.startSec).toBeCloseTo(3.5, 3);
  });

  it('找不到本地引擎时明说怎么装，并写明不会有云端兜底', async () => {
    await expect(transcribeFile('/tmp/x.wav', { engine: undefined, runner: async () => ({ stdout: '', stderr: '' }) }))
      .rejects.toThrow(/不会有云端兜底|本地转写引擎/);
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
    await expect(transcribeRecording(db2, id, { engine })).rejects.toThrow(/已不在/);
  });

  it('引擎产出空内容要显式失败', async () => {
    await expect(
      transcribeFile(path.join(d2, 'a.wav'), { engine, runner: async () => ({ stdout: '  ', stderr: '' }) }),
    ).rejects.toThrow(/音频文件不存在/);
    fs.writeFileSync(path.join(d2, 'a.wav'), 'x');
    await expect(
      transcribeFile(path.join(d2, 'a.wav'), { engine, runner: async () => ({ stdout: '  ', stderr: '' }) }),
    ).rejects.toThrow(/产出为空/);
  });

  it('认不出时间戳就退回整段文本，但如实报告「没有分段」', async () => {
    fs.writeFileSync(path.join(d2, 'b.wav'), 'x');
    const t = await transcribeFile(path.join(d2, 'b.wav'), {
      engine, runner: async () => ({ stdout: '一整段没有时间戳的文字', stderr: '' }),
    });
    expect(t.text).toBe('一整段没有时间戳的文字');
    expect(t.segments).toHaveLength(0);
  });
});
