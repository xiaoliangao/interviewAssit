import type { Frame } from '@assit/core';
import { decodeArgs, lineSplitter, paths, writeFrame } from '@assit/core';
import { closeDb, registerHandlers } from './handlers.js';
import { rejectAllHostCalls, settleHostReply } from './host.js';
import { lookup, registered } from './registry.js';

/**
 * 领域进程。stdin 收帧、stdout 回帧，除此之外不和外界说话。
 *
 * 它是唯一打开数据库的进程 —— 这不是洁癖：`db/file-ops.ts` 的
 * prepared → committed → published 协议和 `openDb()` 的启动恢复都假设
 * 只有一个所有者。第二个连接会制造出 core 完全不知道的中间状态。
 *
 * 关于 stdout：**这里绝对不能 console.log**。那会往帧流里插一行不是 JSON 的字，
 * 宿主的解析器就此错位。日志走 `log()` 包成帧，或者走 stderr。
 */

function log(line: string): void {
  writeFrame(process.stdout, { t: 'log', line });
}

async function dispatch(ch: string, rawArgs: unknown[]): Promise<unknown> {
  const fn = lookup(ch);
  if (!fn) throw new Error(`没有实现的通道：${ch}`);
  return await (fn as (...a: unknown[]) => unknown)(...decodeArgs(rawArgs));
}

function main(): void {
  registerHandlers();

  const onFrame = (f: Frame): void => {
    switch (f.t) {
      case 'call':
        void dispatch(f.ch, f.args).then(
          (data) => writeFrame(process.stdout, { t: 'reply', id: f.id, ok: true, data }),
          (e: unknown) =>
            writeFrame(process.stdout, {
              t: 'reply',
              id: f.id,
              ok: false,
              error: e instanceof Error ? e.message : String(e),
            }),
        );
        return;
      case 'notify':
        // 不回帧。失败也只记一行 —— 录音收尾时残留的几帧会走到这里
        void dispatch(f.ch, f.args).catch((e: unknown) => {
          log(`单向通道 ${f.ch} 失败：${e instanceof Error ? e.message : String(e)}`);
        });
        return;
      case 'host-reply':
        settleHostReply(f);
        return;
      default:
        log(`收到预期之外的帧：${f.t}`);
    }
  };

  process.stdin.on('data', lineSplitter(onFrame));
  process.stdin.on('end', () => shutdown(0));

  // 宿主消失时（被 kill、崩溃）stdin 会断。此时不能继续跑着占住数据库
  process.on('SIGTERM', () => shutdown(0));
  process.on('SIGINT', () => shutdown(0));

  writeFrame(process.stdout, {
    t: 'ready',
    pid: process.pid,
    dataDir: paths.data,
    dbPath: paths.db,
  });
  log(`已注册 ${registered().length} 个通道`);
}

let closing = false;
function shutdown(code: number): void {
  if (closing) return;
  closing = true;
  rejectAllHostCalls('sidecar 正在退出');
  try {
    closeDb();
  } catch {
    // 退出路径上关库失败没有补救办法，也不该盖住真正的退出原因
  }
  process.exit(code);
}

main();
