import type { Frame, HostChannel, HostParamsOf, HostResultOf } from '@assit/core';
import { writeFrame } from '@assit/core';

/**
 * 反向调用：sidecar 向外壳要一项它自己做不到的能力（见 core 的 HostProtocol）。
 *
 * 等待中的调用记在这个 Map 里。宿主崩了不会有人来结算它们，所以进程退出时
 * 要把它们一起拒掉 —— 否则界面上就是一个永远转下去的圈。
 */
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let seq = 0;

export function host<C extends HostChannel>(
  channel: C,
  args: HostParamsOf<C>,
): Promise<HostResultOf<C>> {
  const id = ++seq;
  return new Promise<HostResultOf<C>>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    writeFrame(process.stdout, { t: 'host-call', id, ch: channel, args: args as unknown[] });
  });
}

export function settleHostReply(f: Extract<Frame, { t: 'host-reply' }>): void {
  const w = pending.get(f.id);
  if (!w) return;
  pending.delete(f.id);
  if (f.ok) w.resolve(f.data);
  else w.reject(new Error(f.error));
}

export function rejectAllHostCalls(reason: string): void {
  for (const [, w] of pending) w.reject(new Error(reason));
  pending.clear();
}
