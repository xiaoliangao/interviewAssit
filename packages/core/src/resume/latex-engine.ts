import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../util/proc.js';

/**
 * 编译 LaTeX。
 *
 * ## 为什么不把 LaTeX 当默认
 *
 * 中文 LaTeX 要 XeLaTeX + ctex + 中文字体，一套完整 TeXLive 是几个 GB。
 * 而这个项目已经立过一条规矩（plan S1.7）：**没有系统 Chrome 也要能出 PDF。**
 * 同一条规矩在这里就是：没装 TeX 也要能出简历。
 *
 * 所以 LaTeX 是可选增强：装了就有五套排版更讲究的模板，没装则
 * HTML 那五套照常工作，而且**明说该装什么**，不是甩一个 TeX 报错。
 *
 * ## 优先 tectonic
 *
 * tectonic 是单个二进制，按需下载宏包，装起来一条 brew 命令。
 * 让人为了一份简历装 4GB 的 TeXLive 是不合理的要求，所以先找它。
 */

export interface LatexEngine {
  /** 可执行文件名 */
  cmd: string;
  kind: 'tectonic' | 'xelatex';
  version: string;
}

export interface EngineProbe {
  engine: LatexEngine | null;
  /** 没有引擎时，告诉人该装什么。**要能直接照着做** */
  reason: string | null;
  install: string[];
}

const NOT_FOUND: Omit<EngineProbe, 'engine'> = {
  reason:
    '本机没有 LaTeX 引擎。LaTeX 模板排版更讲究，但它是可选的 —— ' +
    'HTML 那几套模板不需要任何额外安装，现在就能用。',
  install: [
    'brew install tectonic          # 推荐：单个二进制，宏包按需下载',
    'brew install --cask mactex     # 或者完整 TeXLive（约 4GB）',
    'sudo apt install texlive-xetex texlive-lang-chinese   # Debian / Ubuntu',
  ],
};

export async function probeLatex(signal?: AbortSignal): Promise<EngineProbe> {
  // tectonic 在前：装起来一条命令，不用管宏包
  const t = await run('tectonic', ['--version'], { timeoutMs: 8000, signal });
  if (t.ok) {
    return { engine: { cmd: 'tectonic', kind: 'tectonic', version: t.stdout.trim().slice(0, 60) }, reason: null, install: [] };
  }
  const x = await run('xelatex', ['--version'], { timeoutMs: 8000, signal });
  if (x.ok) {
    return {
      engine: { cmd: 'xelatex', kind: 'xelatex', version: x.stdout.split('\n')[0]?.trim().slice(0, 60) ?? '' },
      reason: null,
      install: [],
    };
  }
  return { engine: null, ...NOT_FOUND };
}

export interface LatexResult {
  ok: boolean;
  pdfPath?: string;
  /** 编译失败时的可读原因。**TeX 的日志有几百行，这里只挑出真正那几行** */
  error?: string;
  engine?: string;
  /** 完整日志的落盘位置，排查用 */
  logPath?: string;
}

/**
 * TeX 的日志能有几百行，真正的错误藏在 `!` 开头的那几行里。
 * 原样甩给用户等于没说 —— 他要么放弃，要么去搜一个跟真实原因无关的报错。
 */
function pickError(log: string): string {
  const lines = log.split('\n');
  const hits: string[] = [];
  for (const [i, l] of lines.entries()) {
    if (!l.startsWith('!')) continue;
    hits.push(l.trim());
    // 紧跟着的 l.NNN 行指出出错位置，比错误本身有用
    for (const nxt of lines.slice(i + 1, i + 4)) {
      if (/^l\.\d+/.test(nxt.trim())) hits.push(nxt.trim());
    }
    if (hits.length > 8) break;
  }
  if (hits.length > 0) return hits.join('\n');

  // 常见的「不是 ! 开头」的失败：缺字体、缺宏包
  const font = /Font .*? cannot be found|无法找到字体|fontspec error/i.exec(log);
  if (font) {
    return `缺字体：${font[0]}\n这个模板指定了本机没有的中文字体。换一个模板，或者装上对应字体。`;
  }
  const pkg = /File `([^']+)' not found|LaTeX Error: File `([^']+)'/.exec(log);
  if (pkg) return `缺宏包：${pkg[1] ?? pkg[2]}。tectonic 会自动下载；TeXLive 需要 tlmgr install。`;
  return log.split('\n').slice(-25).join('\n').trim() || '编译失败，但日志里没有可识别的错误。';
}

export interface CompileOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 日志留在哪。不传就跟 PDF 放一起 */
  logPath?: string;
}

/**
 * 把一段 .tex 编译成 PDF。
 *
 * 在临时目录里编：LaTeX 会吐出一堆 `.aux` / `.log` / `.out`，
 * 让它们落在用户的输出目录里只会让人以为出了什么问题。
 */
export async function compileLatex(
  source: string,
  outPdf: string,
  engine: LatexEngine,
  opts: CompileOptions = {},
): Promise<LatexResult> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-tex-'));
  const texFile = path.join(dir, 'resume.tex');
  fs.writeFileSync(texFile, source, 'utf8');

  try {
    const args =
      engine.kind === 'tectonic'
        ? ['--outdir', dir, '--keep-logs', '--print', texFile]
        : ['-interaction=nonstopmode', '-halt-on-error', `-output-directory=${dir}`, texFile];

    // xelatex 要跑两遍才能把交叉引用和 \hfill 的宽度定下来。
    // tectonic 自己会判断要跑几遍，不用我们操心。
    const passes = engine.kind === 'tectonic' ? 1 : 2;
    let last = await run(engine.cmd, args, { cwd: dir, signal: opts.signal, timeoutMs: opts.timeoutMs ?? 120_000 });
    for (let i = 1; i < passes && last.ok; i++) {
      last = await run(engine.cmd, args, { cwd: dir, signal: opts.signal, timeoutMs: opts.timeoutMs ?? 120_000 });
    }

    const produced = path.join(dir, 'resume.pdf');
    const logFile = path.join(dir, 'resume.log');
    const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : `${last.stdout}\n${last.stderr}`;

    // **以产物为准，不以退出码为准。** xelatex 在 nonstopmode 下经常
    // 报一堆 warning 然后正常退出，也经常吐出一个能用的 PDF 却返回非 0。
    if (!fs.existsSync(produced)) {
      const lp = opts.logPath ?? `${outPdf}.log`;
      fs.mkdirSync(path.dirname(lp), { recursive: true });
      fs.writeFileSync(lp, log, 'utf8');
      return {
        ok: false,
        error: last.aborted ? '已取消' : pickError(log),
        engine: engine.cmd,
        logPath: lp,
      };
    }

    fs.mkdirSync(path.dirname(outPdf), { recursive: true });
    fs.copyFileSync(produced, outPdf);
    return { ok: true, pdfPath: outPdf, engine: engine.cmd };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
