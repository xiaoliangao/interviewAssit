import { execFile, execFileSync, spawn } from 'node:child_process';

/**
 * 面试官把题念出来（DESIGN §8.3）。
 *
 * ## 为什么是系统自带的 say
 *
 * §8.3 当时写的是「TTS 不进 MVP，接口抽象成 TTSProvider，云端起步」。
 * 云端起步这半句现在不成立了，原因不是工程偏好，是隐私约束：
 *
 * 模拟面试的题面里带着你的简历内容 —— 「你提到把超卖工单从每周 12 单降到 0，
 * 这个数怎么测的」。把这句话发给一个云端 TTS，等于把你账本里那条主张
 * 发出去了。`claims.visibility` 默认是 private，路由层本来就会拦住它
 * （§10.3），所以能用的只有本机 TTS。
 *
 * macOS 自带的 `say` 就是一个本机 TTS，中文音色十来个，零依赖、零安装。
 * 音色谈不上好听，但这条链路的价值在于**题问得对不对**，不在于声音 ——
 * §8.3 里那句「先做 TTS 的典型下场是声音很好听，但追问的质量撑不住第二轮」
 * 现在依然成立。真要换更好的本机引擎（CosyVoice / IndexTTS），换的是这一个
 * 文件，上面那层不用动。
 *
 * ## 题面走 stdin，不走 argv
 *
 * `ps` 能看到任何进程的命令行。题面里有你的项目细节和指标，
 * 和 token 不能进 argv 是同一条规矩（§13.5）—— 顺带还免掉了中文引号
 * 和换行的转义问题。
 */

export class NoLocalVoice extends Error {
  constructor(detail: string) {
    super(
      `没有可用的本机语音。${detail}\n\n` +
        '模拟面试的题面里带着你简历上的内容，所以不接云端 TTS —— ' +
        '那等于把账本里的主张发出去。没有本机语音时用文字模式，问题一样问。',
    );
    this.name = 'NoLocalVoice';
  }
}

/** 本机有没有 say。没有不是错误，是一种状态：文字模式照样能跑 */
export function hasLocalVoice(): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync('which', ['say'], { encoding: 'utf8' });
    return true;
  } catch {
    return false;
  }
}

export interface Voice {
  /** 传给 say -v 的那个名字。有的带括号，原样传 */
  id: string;
  /** 给人看的短名 */
  label: string;
  locale: string;
}

/**
 * 本机的中文音色。
 *
 * `say -v '?'` 一行一个，格式是 `名字<空格填充>locale  # 示例句`。
 * 名字里可能有空格和括号（`Grandma (中文（中国大陆）)`），所以按 locale
 * 那一列往前切，不能按空格 split。
 */
export function chineseVoices(): Voice[] {
  if (!hasLocalVoice()) return [];
  let out = '';
  try {
    out = execFileSync('say', ['-v', '?'], { encoding: 'utf8', maxBuffer: 1 << 20 });
  } catch {
    return [];
  }
  // 同一个音色在 zh_CN / zh_TW / zh_HK 下各出现一次，而去掉括号之后
  // 名字是一样的 —— 不去重的话下拉里会出现两个「Eddy」，选哪个都一样。
  // 大陆岗位的面试官说普通话，所以 zh_CN 优先。
  const RANK: Record<string, number> = { zh_CN: 0, zh_TW: 1, zh_HK: 2 };
  const byLabel = new Map<string, Voice>();
  for (const line of out.split('\n')) {
    const m = /^(.*\S)\s+(zh_CN|zh_TW|zh_HK)\s/.exec(line);
    if (!m) continue;
    const id = m[1]!;
    const locale = m[2]!;
    const label = id.replace(/\s*\(.*\)\s*$/, '');
    const had = byLabel.get(label);
    if (!had || (RANK[locale] ?? 9) < (RANK[had.locale] ?? 9)) byLabel.set(label, { id, label, locale });
  }
  return [...byLabel.values()];
}

/** 库里有这个音色就用，没有就交给 say 自己挑默认 */
export function pickVoice(preferred?: string | null): string | null {
  const vs = chineseVoices();
  if (vs.length === 0) return null;
  if (preferred && vs.some((v) => v.id === preferred)) return preferred;
  // Tingting 是 macOS 上跟了十几年的普通话音色，在几乎每台机器上都在
  return vs.find((v) => v.label === 'Tingting')?.id ?? vs[0]!.id;
}

export interface SpeakHandle {
  /** 念完了。被打断时也会 resolve —— 打断不是错误 */
  done: Promise<void>;
  stop: () => void;
}

export interface SpeakOptions {
  voice?: string | null;
  /** 每分钟字数。面试官的语速比默认慢一点更像真人 */
  rate?: number;
}

/**
 * 念一段话。返回的句柄可以中途打断 —— 你听懂了就不必等它念完。
 */
export function speak(text: string, opts: SpeakOptions = {}): SpeakHandle {
  if (!hasLocalVoice()) {
    throw new NoLocalVoice(
      process.platform === 'darwin' ? '找不到 say 命令。' : `当前系统是 ${process.platform}，只在 macOS 上实现了本机语音。`,
    );
  }
  const args: string[] = [];
  const voice = pickVoice(opts.voice);
  if (voice) args.push('-v', voice);
  if (opts.rate) args.push('-r', String(Math.max(80, Math.min(400, Math.round(opts.rate)))));

  const child = spawn('say', args, { stdio: ['pipe', 'ignore', 'ignore'] });
  // 题面从 stdin 进去，不出现在命令行里
  child.stdin.end(text);

  let stopped = false;
  const done = new Promise<void>((resolve) => {
    child.on('close', () => resolve());
    child.on('error', () => resolve());
  });

  return {
    done,
    stop: () => {
      if (stopped) return;
      stopped = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // 已经念完了。什么都不用做
      }
    },
  };
}

/** 把一段话录成音频文件（备战包里存一份「这道题听起来是什么样」用得上） */
export async function speakToFile(text: string, file: string, opts: SpeakOptions = {}): Promise<void> {
  if (!hasLocalVoice()) throw new NoLocalVoice('找不到 say 命令。');
  const args: string[] = [];
  const voice = pickVoice(opts.voice);
  if (voice) args.push('-v', voice);
  args.push('-o', file);
  await new Promise<void>((resolve, reject) => {
    const child = execFile('say', args, (err) => (err ? reject(err) : resolve()));
    child.stdin?.end(text);
  });
}
