import type { Visibility } from '@assit/contract';
import { NoProviderAvailable, PrivacyBlocked, type Provider, type Task } from './types.js';
import { buildRegistry, canHandle, routesWithConfig, type RouteTable } from './registry.js';

export interface RouterOptions {
  registry?: Map<string, Provider>;
  routes?: RouteTable;
  /** 注入可用性判断，测试用；不传则真去探测。 */
  availability?: (id: string) => Promise<boolean> | boolean;
}

export interface RouteDecision {
  provider: Provider;
  chain: string[];
  skippedForPrivacy: { id: string; max: Visibility }[];
  skippedForAvailability: string[];
}

/**
 * 按任务 + 载荷敏感级选 provider。
 *
 * 两种失败必须区分开：
 *   - 有候选，但全都扛不住这个敏感级 -> PrivacyBlocked（去配本地模型）
 *   - 压根没有可用的                 -> NoProviderAvailable（去配 key）
 * 混成一个错误的话，你分不清该装本机推理还是该填 API key。
 *
 * 两种错误都带上「链上配过、却连不上的本机接入点」：装了没开和压根没装，
 * 要做的事不一样，报错得说出是哪一种。
 */
export async function route(
  task: Task,
  visibility: Visibility,
  opts: RouterOptions = {},
): Promise<RouteDecision> {
  // 默认读用户配置：在设置里配了接入点却路由不到它，等于那一页是个摆设。
  const registry = opts.registry ?? buildRegistry();
  const routes = opts.routes ?? routesWithConfig();
  // 表里没有这个任务 = 一个接入点都没配。没有默认值可退：不替你挑一个出口
  const entry = routes[task];
  if (!entry) throw new NoProviderAvailable(task, visibility);

  const chain = [entry.provider, ...entry.fallback];
  const skippedForPrivacy: { id: string; max: Visibility }[] = [];
  const skippedForAvailability: string[] = [];

  for (const id of chain) {
    const p = registry.get(id);
    if (!p) {
      skippedForAvailability.push(id);
      continue;
    }
    if (!canHandle(p.spec, visibility)) {
      skippedForPrivacy.push({ id, max: p.spec.max_visibility });
      continue;
    }
    const available = opts.availability ? await opts.availability(id) : await p.isAvailable();
    if (!available) {
      skippedForAvailability.push(id);
      continue;
    }
    return { provider: p, chain, skippedForPrivacy, skippedForAvailability };
  }

  // 够得上这个敏感级、只是没开的本机接入点。够不上的不算 —— 它开着也帮不上忙
  const localDown = skippedForAvailability.filter((id) => {
    const p = registry.get(id);
    return p?.spec.kind === 'local' && canHandle(p.spec, visibility);
  });
  // 只要有 provider 是因为敏感级被挡下的，就报隐私错误 —— 这比「没有可用 provider」
  // 更准确，也更可行动：用户需要知道的是「装个本地模型」而不是「检查网络」。
  if (skippedForPrivacy.length > 0) {
    throw new PrivacyBlocked(task, visibility, skippedForPrivacy, localDown);
  }
  throw new NoProviderAvailable(task, visibility, localDown);
}
