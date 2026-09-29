import type { ParamsOf, ResultOf, SidecarChannel } from '@assit/core';

/**
 * 通道注册表。
 *
 * `on()` 的签名把两件事钉死在编译期：通道名必须在协议里，参数和返回类型必须对得上。
 * 而且它收的是 `SidecarChannel` —— 纯外壳的那几个通道（换主题、开外链）在这里
 * 根本写不出来，写了就编译不过，不用靠约定去记。
 */
type Fn = (...args: never[]) => unknown;

const table = new Map<string, Fn>();

export function on<C extends SidecarChannel>(
  channel: C,
  fn: (...args: ParamsOf<C>) => ResultOf<C> | Promise<ResultOf<C>>,
): void {
  if (table.has(channel)) throw new Error(`通道 ${channel} 注册了两次`);
  table.set(channel, fn as Fn);
}

export function lookup(channel: string): Fn | undefined {
  return table.get(channel);
}

export function registered(): string[] {
  return [...table.keys()];
}
