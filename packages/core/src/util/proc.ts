import { spawn } from 'node:child_process';

/**
 * 跑一个外部命令，**不阻塞调用者所在的线程**（code-review R10）。
 *
 * 为什么这件事是个缺陷而不是风格问题：core 的这些函数会在 Electron
 * **主进程**里被调用。`spawnSync` 期间主进程什么都干不了 ——
 * 窗口不响应、其他 IPC 排队，而面试录音的分片正是走 IPC 落盘的。
 * 一次克隆大仓库可以卡住几分钟，界面上显示的「克隆中…」
 * 只是渲染进程还在动，主进程其实已经停了。
 *
 * `Promise.resolve(syncThing())` 不解决任何问题：同步函数在 Promise
 * 被创建之前就已经跑完了。
 */

export interface RunResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  /** 被取消或超时 */
  aborted: boolean;
  /**
   * 输出撞到了 maxBytes 上限，拿到的不是全部。
   *
   * **必须暴露出来。** 悄悄截断的后果不是「少几行日志」：`git log --numstat`
   * 被截一半，归因会算出一个看起来很正常、其实偏小的提交数 ——
   * 没有报错、没有警告，而简历上的「我占这个模块 62%」就是从这个数来的。
   */
  truncated: boolean;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 输出上限，防止一条命令把内存吃光 */
  maxBytes?: number;
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const maxBytes = opts.maxBytes ?? 64 * 1024 * 1024;
  return new Promise<RunResult>((resolve) => {
    let out = '';
    let err = '';
    let aborted = false;
    let truncated = false;
    let settled = false;

    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const finish = (r: RunResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };

    const kill = (): void => {
      aborted = true;
      child.kill('SIGTERM');
      // 给它一点收尾时间，赖着不走就 SIGKILL
      setTimeout(() => child.kill('SIGKILL'), 3000).unref?.();
    };

    const onAbort = (): void => kill();
    const timer = opts.timeoutMs ? setTimeout(kill, opts.timeoutMs) : (undefined as never);
    if (opts.signal) {
      if (opts.signal.aborted) kill();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', (b: Buffer) => {
      if (out.length < maxBytes) out += b.toString('utf8');
      else truncated = true;
    });
    child.stderr?.on('data', (b: Buffer) => {
      if (err.length < maxBytes) err += b.toString('utf8');
      else truncated = true;
    });
    child.on('error', (e) => {
      finish({ ok: false, code: null, stdout: out, stderr: String(e.message), aborted, truncated });
    });
    child.on('close', (code) => {
      finish({ ok: code === 0 && !aborted, code, stdout: out, stderr: err, aborted, truncated });
    });
  });
}

/** 命令在不在。探测本身也不能阻塞主进程。 */
export async function has(cmd: string, arg = '--version'): Promise<boolean> {
  const r = await run(cmd, [arg], { timeoutMs: 5000 });
  return r.ok;
}
