/**
 * WAV 的读取（DESIGN §8.5）。
 *
 * 这个文件曾经是个增量写入器 —— 那时录音在应用内进行，边录边写。
 * 改成「只接受导入别处录好的文件」之后，需要的正好相反：**读**。
 * 导入一份 WAV 时要知道它多长、什么采样率，而这两件事只能从头里解析出来。
 *
 * 不引入音频库：WAV 头是一段固定布局的字节，解析它是三十行的事，
 * 而为了这三十行拖进一个能解 mp3/aac 的依赖，代价完全不成比例。
 * 非 WAV 的格式交给 ffmpeg（有就转码，没有就明说），不在这里解。
 */

export const WAV_HEADER_BYTES = 44;

export interface WavFormat {
  sampleRate: number;
  /** 声道数。转写引擎吃单声道 */
  channels: number;
  /** 位深。whisper 系模型吃的是 PCM16 */
  bitsPerSample: number;
}

export const DEFAULT_WAV_FORMAT: WavFormat = {
  sampleRate: 16_000,
  channels: 1,
  bitsPerSample: 16,
};

/** PCM 字节数 → 秒。保留期清理和界面上的时长都用它。 */
export function wavDurationSec(fmt: WavFormat, dataBytes: number): number {
  const bytesPerSec = (fmt.sampleRate * fmt.channels * fmt.bitsPerSample) / 8;
  return bytesPerSec === 0 ? 0 : dataBytes / bytesPerSec;
}

export interface WavInfo {
  format: WavFormat;
  /** data 块里的字节数 —— 不含任何头 */
  dataBytes: number;
  durationSec: number;
}

/**
 * 解析 WAV 头。不是 WAV 就返回 null，不抛错 ——
 * 调用方拿它来判断「这份文件要不要先转码」，那是正常分支不是异常。
 *
 * 必须逐块走而不是直接读固定偏移：录音笔和剪辑软件常在 `fmt ` 和 `data`
 * 之间塞 `LIST`/`fact` 块，按 44 字节的经典布局硬读会把块头当成音频数据，
 * 算出来的时长偏长，而文件本身完全正常。
 */
export function readWavInfo(buf: Buffer): WavInfo | null {
  if (buf.length < 12) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  if (buf.toString('ascii', 8, 12) !== 'WAVE') return null;

  let fmt: WavFormat | null = null;
  let dataBytes: number | null = null;

  let at = 12;
  while (at + 8 <= buf.length) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    const body = at + 8;

    if (id === 'fmt ' && body + 16 <= buf.length) {
      fmt = {
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      // 头里写的长度可能比实际大 —— 录制中途断电的文件就是这样。
      // 取两者的小值，宁可少算几秒也不要报一个不存在的时长
      dataBytes = Math.min(size, Math.max(0, buf.length - body));
      break;
    }
    // 块是字对齐的：奇数长度后面补一个填充字节
    at = body + size + (size % 2);
  }

  if (!fmt || dataBytes === null) return null;
  if (fmt.sampleRate <= 0 || fmt.channels <= 0 || fmt.bitsPerSample <= 0) return null;
  return { format: fmt, dataBytes, durationSec: wavDurationSec(fmt, dataBytes) };
}
