import type { Visibility } from '@assit/contract';
import { route, type RouterOptions } from './router.js';
import { NoProviderAvailable, PrivacyBlocked, type Task } from './types.js';

/**
 * 「这一步现在走不走得通」—— 在点按钮**之前**问，不发任何生成请求。
 *
 * 同采集那条规矩：缺什么要在点之前说出来。点下去等十秒再告诉你「没有接入点」，
 * 和按钮一开始就写着「去设置里配一个」，后者省掉的是一次白等和一次困惑。
 *
 * 两种「不通」分开报：`privacy`（有接入点，但敏感级扛不住 → 给它打开「允许处理私有内容」
 * 或配本机推理服务）和 `none`（压根没有 → 去配一个）。界面据此给不同的出路。
 * 判断就是路由本身（`route()`），不另写一份规则 —— 另写的那份迟早和真正发请求时的判断漂开
 */
export interface ModelGate {
  task: Task;
  visibility: Visibility;
  ok: boolean;
  /** 不通的原因。ok 时为 null */
  reason: 'privacy' | 'none' | null;
  /** 原样上屏的那句话（PrivacyBlocked / NoProviderAvailable 自己的文案） */
  message: string | null;
  /** 通的时候走哪个接入点 */
  provider: string | null;
}

export async function modelGate(
  task: Task,
  visibility: Visibility,
  opts: RouterOptions = {},
): Promise<ModelGate> {
  try {
    const d = await route(task, visibility, opts);
    return { task, visibility, ok: true, reason: null, message: null, provider: d.provider.spec.id };
  } catch (e) {
    if (e instanceof PrivacyBlocked) {
      return { task, visibility, ok: false, reason: 'privacy', message: e.message, provider: null };
    }
    if (e instanceof NoProviderAvailable) {
      return { task, visibility, ok: false, reason: 'none', message: e.message, provider: null };
    }
    throw e;
  }
}
