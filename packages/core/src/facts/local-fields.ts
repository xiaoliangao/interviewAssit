import type { Profile } from '@assit/contract';
import { getStoredSecret, setStoredSecrets } from '../util/secrets.js';

/**
 * 只存在本机的那几项个人资料：证件号码、紧急联系人（2026-10-05 用户：「和 key 这些一样，在本机保存」）。
 *
 * 和模型 key 记在同一个文件里（`secrets/secrets.json`，0600，**不进备份**），不进 `facts/profile.yaml` ——
 * 那个文件进备份，`facts/` 还建议做成一个 git 仓库，证件号码和别人的手机号不该跟着走。
 * 填表时由程序照填，值不给模型看（资料库里这几项都是 secret）。
 *
 * 读的时候并回个人资料的 `fields` 里，界面和资料库照常按字段名用；写的时候从 `fields` 里摘出来，
 * 一个字都不落进 yaml。早一版 `id.number` 是存在 yaml 里的：读时 yaml 里的值兜底，下一次保存就搬走
 */
export const LOCAL_FIELDS = ['id.number', 'emergency.name', 'emergency.relation', 'emergency.phone'] as const;

const LOCAL = new Set<string>(LOCAL_FIELDS);
const account = (key: string): string => `profile:${key}`;

export function isLocalField(key: string): boolean {
  return LOCAL.has(key);
}

export function readLocalFields(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of LOCAL_FIELDS) {
    const v = getStoredSecret(account(k));
    if (v) out[k] = v;
  }
  return out;
}

/**
 * 按草稿写：草稿里有值的存，没有的删 —— 界面上清空一格，草稿里就没有这个键了（Swift 那边空串记成 nil）。
 * 所以只该拿「从读回来的、已经并过本机字段的」草稿来存，不然会把本机那份删掉
 */
export function writeLocalFields(fields: Record<string, unknown>): void {
  setStoredSecrets(Object.fromEntries(LOCAL_FIELDS.map((k) => {
    const v = fields[k];
    return [account(k), typeof v === 'string' ? v.trim() : ''];
  })));
}

/** 个人资料并上本机那几项（本机的为准）。填表、资料库用 */
export function withLocalFields(profile: Profile): Profile {
  return { ...profile, fields: { ...profile.fields, ...readLocalFields() } };
}
