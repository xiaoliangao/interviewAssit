import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { putArtifact } from '../artifacts.js';
import type { Db } from '../db/index.js';
import { newId } from '../util/hash.js';
import { readWavInfo } from './wav.js';

/**
 * 面试录音：导入已有文件，本地解析（DESIGN §8.5）。
 *
 * **这个工具不录音。** 早先的设计是应用内一键录制 —— 省掉「翻手机、导出、
 * 拖进来」那点摩擦。改掉它的理由不是摩擦不存在，而是：一个会在面试当下
 * 打开麦克风和系统音频的工具，和「跑在你自己机器上、给你自己用」之间
 * 差着一整类风险。录音这件事交回给你自己的录音笔/手机，本工具只做
 * 面试之后的那一半 —— 存档、本地转写、复盘。
 *
 * 剩下的这一半仍然守着原来的三条：
 *
 * - 音频按内容寻址存进 `data/artifacts/`，和 JD、简历、表单快照一视同仁
 * - 转写默认在本机做；云端要逐接入点声明 + 逐次确认，永远不是本机失败后的兜底（见 transcribe.ts）
 * - N 天后自动删音频，但**记录行永远留着** —— 行里剩下的是
 *   「哪天、哪个岗位、多久」，不含任何声音内容，却正是复盘要的东西
 */

export const DEFAULT_RETENTION_DAYS = 30;

export interface ImportRecordingInput {
  /** 录音文件在你机器上的路径。原文件不会被改动，也不会被删 */
  file: string;
  label?: string;
  jobId?: string | null;
  /**
   * 你在导入这一刻的确认。
   *
   * 故意不接受布尔值：这里要的是时间戳，将来要能回答「那份录音，
   * 我是什么时候确认可以拿进来的」。
   *
   * 它**证明不了对方同意过** —— 录音发生在这个工具之外，工具能记下的
   * 只有你自己的声明。这条区别写在这里，是因为它在界面上也必须说清楚。
   */
  consentConfirmedAt: string;
  /** 这场面试是什么时候的。不填就用文件的修改时间 */
  recordedAt?: string;
  retentionDays?: number;
  /** 注入用：把非 WAV 转成 16kHz 单声道 WAV。默认调本机 ffmpeg */
  transcode?: (src: string, dst: string) => void;
  /** 注入用：查一个命令在不在 PATH 上 */
  which?: (bin: string) => string | null;
}

export interface ImportedRecording {
  id: string;
  sha256: string;
  file: string;
  bytes: number;
  durationSec: number;
  deduped: boolean;
  /** 从哪个格式转过来的。没转码就是 null */
  transcodedFrom: string | null;
  /**
   * 存进去了，但本机转写引擎读不了这个格式。
   *
   * 这不是失败 —— 存档本身是有价值的，行也在。但界面必须把它和
   * 「导进来了，随时可以转写」区分开，否则你会以为下一步点了就能出文字
   */
  needsConversion: boolean;
  note: string | null;
}

function whichBin(bin: string): string | null {
  try {
    return execFileSync('which', [bin], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

function ffmpegTranscode(src: string, dst: string): void {
  // 16kHz 单声道 PCM16 —— whisper 系模型要的就是这个，
  // 让 ffmpeg 一次到位，省得转写时再转一遍
  execFileSync(
    'ffmpeg',
    ['-nostdin', '-y', '-i', src, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', dst],
    { stdio: 'ignore', timeout: 10 * 60_000 },
  );
}

/**
 * 导入一份录音。
 *
 * 非 WAV 的处理是这个函数里唯一需要判断的地方：
 * 有 ffmpeg 就转成 16kHz 单声道 WAV 再存（转写引擎认得，体积也小得多）；
 * 没有 ffmpeg 就**原样存档**并把话说明白 —— 而不是拒绝导入。
 * 存档和转写是两件事，后者缺条件不该连累前者：你手上那份录音可能
 * 三个月后才想起来要听，那时候再装 ffmpeg 也来得及。
 */
export function importRecording(db: Db, input: ImportRecordingInput): ImportedRecording {
  if (!input.consentConfirmedAt) {
    // 这个错误不该出现在界面上 —— 出现了说明有人绕过了确认那一步
    throw new Error('没有导入确认，不允许入库（DESIGN §13.3）');
  }
  const src = input.file;
  if (!src || !fs.existsSync(src)) throw new Error(`找不到这份录音：${path.basename(src || '')}`);

  const stat = fs.statSync(src);
  if (!stat.isFile() || stat.size === 0) throw new Error('这不是一份可用的音频文件（空文件或目录）');

  const ext = path.extname(src).toLowerCase();
  const label = (input.label ?? path.basename(src, ext)).trim();
  if (!label) throw new Error('录音要有名字，否则三天后你分不清哪场是哪场');

  const which = input.which ?? whichBin;
  const transcode = input.transcode ?? ffmpegTranscode;

  let buf = fs.readFileSync(src);
  let info = readWavInfo(buf);
  let transcodedFrom: string | null = null;
  let needsConversion = false;
  let note: string | null = null;

  if (!info) {
    if (which('ffmpeg')) {
      const tmp = path.join(os.tmpdir(), `${newId('rec_')}.wav`);
      try {
        transcode(src, tmp);
        const converted = fs.readFileSync(tmp);
        const cInfo = readWavInfo(converted);
        if (cInfo) {
          buf = converted;
          info = cInfo;
          transcodedFrom = ext || '未知格式';
          note = `导入时从 ${transcodedFrom} 转成了 16kHz 单声道 WAV`;
        }
      } catch {
        // 转码失败照样存原文件。理由同上：存档不该被转写的前置条件拖垮
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
    if (!info) {
      needsConversion = true;
      note =
        `${ext || '这个格式'} 本机转写引擎读不了。音频已经存档，` +
        '装上 ffmpeg 之后重新导入一次就能转写，或者先自己导出成 WAV。';
    }
  }

  const stored = putArtifact(db, 'interview_audio', `interview${info ? '.wav' : ext}`, buf);
  const id = newId('rec_');
  const days = input.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const purgeAfter = new Date(Date.now() + days * 86_400_000).toISOString();
  // 录音是什么时候的，比「你什么时候导的」有用得多 ——
  // 复盘时你找的是「上周三腾讯那场」
  const recordedAt = input.recordedAt ?? stat.mtime.toISOString();

  db.prepare(
    `INSERT INTO interview_recordings
       (id, job_id, label, status, sources, consent_confirmed_at, started_at, stopped_at,
        duration_sec, bytes, sample_rate, sha256, file, purge_after, note)
     VALUES (?,?,?,'stopped','imported',?,?,datetime('now'),?,?,?,?,?,?,?)`,
  ).run(
    id, input.jobId ?? null, label,
    input.consentConfirmedAt, recordedAt,
    info?.durationSec ?? 0, stored.bytes,
    // 采样率解析不出来就存 0，不拿默认值冒充。「未解析」和「16kHz」是两回事
    info?.format.sampleRate ?? 0,
    stored.sha256, stored.file, purgeAfter, note,
  );

  return {
    id,
    sha256: stored.sha256,
    file: stored.file,
    bytes: stored.bytes,
    durationSec: info?.durationSec ?? 0,
    deduped: stored.deduped,
    transcodedFrom,
    needsConversion,
    note,
  };
}

export interface RecordingRow {
  id: string;
  jobId: string | null;
  label: string;
  status: string;
  sources: string;
  consentConfirmedAt: string;
  startedAt: string;
  stoppedAt: string | null;
  durationSec: number;
  bytes: number;
  sha256: string | null;
  file: string | null;
  purgeAfter: string | null;
  keep: boolean;
  hasTranscript: boolean;
  note: string | null;
  error: string | null;
  /** 文件还在不在。过期清理跑过之后，行还在但文件没了 */
  fileExists: boolean;
  /** 采样率没解析出来（非 WAV 又没 ffmpeg），转写会失败 */
  needsConversion: boolean;
  /** 在哪转的写：whisper-cpp / faster-whisper / cloud:<接入点 id>。没转过、或老记录是 null */
  transcribedVia: string | null;
}

function toRow(r: any): RecordingRow {
  return {
    id: r.id,
    jobId: r.job_id,
    label: r.label,
    status: r.status,
    sources: r.sources,
    consentConfirmedAt: r.consent_confirmed_at,
    startedAt: r.started_at,
    stoppedAt: r.stopped_at,
    durationSec: r.duration_sec,
    bytes: r.bytes,
    sha256: r.sha256,
    file: r.file,
    purgeAfter: r.purge_after,
    keep: Boolean(r.keep),
    hasTranscript: Boolean(r.transcript_sha256),
    note: r.note,
    error: r.error,
    fileExists: Boolean(r.file) && fs.existsSync(r.file),
    needsConversion: Boolean(r.file) && r.sample_rate === 0,
    transcribedVia: r.transcribed_via ?? null,
  };
}

export function listRecordings(db: Db, limit = 100): RecordingRow[] {
  const rows = db
    .prepare('SELECT * FROM interview_recordings ORDER BY started_at DESC LIMIT ?')
    .all(limit) as any[];
  return rows.map(toRow);
}

export function getRecording(db: Db, id: string): RecordingRow | null {
  const r = db.prepare('SELECT * FROM interview_recordings WHERE id=?').get(id) as any;
  return r ? toRow(r) : null;
}

export function setRecordingKeep(db: Db, id: string, keep: boolean): void {
  db.prepare('UPDATE interview_recordings SET keep=? WHERE id=?').run(keep ? 1 : 0, id);
}

export function setRecordingJob(db: Db, id: string, jobId: string | null): void {
  db.prepare('UPDATE interview_recordings SET job_id=? WHERE id=?').run(jobId, id);
}

/**
 * 删音频，但保留那一行。
 *
 * 行里剩下的是「哪天、哪个岗位、录了多久」—— 不含任何音频内容，
 * 却正是复盘时唯一还需要的东西。整行删掉等于把自己的面试历史也删了。
 */
export function deleteRecordingAudio(db: Db, id: string): boolean {
  const r = db.prepare('SELECT file FROM interview_recordings WHERE id=?').get(id) as
    | { file: string | null }
    | undefined;
  if (!r?.file) return false;
  fs.rmSync(r.file, { force: true });
  db.prepare("UPDATE interview_recordings SET file=NULL, status='purged' WHERE id=?").run(id);
  return true;
}

export interface PruneResult {
  purged: string[];
  keptByFlag: number;
}

/** 过期清理。`keep=1` 的跳过。默认在应用启动时跑一次。 */
export function pruneRecordings(db: Db, now = new Date()): PruneResult {
  const rows = db
    .prepare(
      `SELECT id, file, keep FROM interview_recordings
        WHERE file IS NOT NULL AND purge_after IS NOT NULL AND purge_after < ?`,
    )
    .all(now.toISOString()) as { id: string; file: string; keep: number }[];
  const purged: string[] = [];
  let keptByFlag = 0;
  for (const r of rows) {
    if (r.keep) {
      keptByFlag += 1;
      continue;
    }
    deleteRecordingAudio(db, r.id);
    purged.push(r.id);
  }
  return { purged, keptByFlag };
}
