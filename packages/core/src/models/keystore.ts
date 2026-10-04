import { deleteSecret, getSecret, setSecret } from '../util/secrets.js';

/**
 * 模型 API key：记在密钥文件里（util/secrets.ts），引用名 `model:<id>`。
 * providers.yaml 里只有接入点的配置，没有 key。
 */

const account = (id: string): string => `model:${id}`;

export function readModelKey(id: string): string | null {
  return getSecret(account(id));
}

/** 空字符串等于「删掉这个 key」。模型 key 首尾的空白一定是复制时带进来的，修掉 */
export function writeModelKey(id: string, key: string): void {
  setSecret(account(id), key.trim());
}

export function deleteModelKey(id: string): void {
  deleteSecret(account(id));
}
