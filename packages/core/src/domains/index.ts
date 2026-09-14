import { SWE } from './swe.js';
import { DEFAULT_DOMAIN, type Domain } from './types.js';

export * from './types.js';
export { SWE };

/**
 * 已实现的职业域。
 *
 * **现在只有一个。** 这不是占位符式的「先放个 Map 以后再说」——
 * 接口本身是照着「第二个进来时不用改调用方」设计的，
 * 但没有第二个实现的接口都是猜的，所以刻意只抽了三样确实能从
 * 计算机身上剥离、且别的职业一定会不同的东西：
 * 职能族、技能清单、证据来源。
 *
 * 打分权重、硬门槛、责任等级、隐私闸门**都不在这里** ——
 * 那些是骨架。一个能改闸门的扩展点，第一个被滥用的就是闸门本身
 * （「我这行不需要边界声明」听起来永远很有道理）。
 */
const REGISTRY: Record<string, Domain> = {
  [SWE.id]: SWE,
};

export function allDomains(): Domain[] {
  return Object.values(REGISTRY);
}

/**
 * 按 id 取。取不到就回默认域 —— 事实库里写了一个还没实现的域名时，
 * 应用要能打开，而不是整个事实库读不出来。
 */
export function domainOf(id: string | null | undefined): Domain {
  return REGISTRY[id ?? ''] ?? REGISTRY[DEFAULT_DOMAIN]!;
}

export function isKnownDomain(id: string): boolean {
  return id in REGISTRY;
}

/** 职能族 → 中文。跨域查：不同域的 value 不重叠，所以可以直接合并查。 */
export function roleLabelIn(domain: Domain, family: string | null | undefined): string {
  if (!family) return '未判定';
  return domain.roleLabels[family] ?? family;
}
