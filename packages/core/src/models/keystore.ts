import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../util/paths.js';
import { deletePassword, getPassword } from '../util/keychain.js';

/**
 * 模型 API key 存在这台机器的 App 数据里（2026-10-04 用户要求：不进系统钥匙串）。
 *
 * 改之前走的是 `security add-generic-password … -w`。`-w` 放在最后的意思是「交互式输两遍」，
 * 它不读管道：我们喂进去的那一行过不了「再输一遍」的校验，最后存进去一个**空密码、照样退出 0**。
 * 界面写着「已保存」，钥匙串里那一项是空的，每个请求都不带鉴权 —— 用户填了 key 却用不了，就是这个。
 *
 * 放在 `<数据目录>/secrets/model-keys.json`，**不放 config/**：config/ 进备份（backup.ts 的 ROOTS），
 * key 不该跟着备份包走、也不该出现在 providers.yaml 里（那个文件人会去看、会贴给别人）。
 * 目录 0700、文件 0600；先写临时文件再改名，写到一半崩了不会留下半个文件。
 *
 * 以前存进钥匙串、而且真存上了的 key（命令行那条路是好的）照样读得到：文件里没有时回头看一眼钥匙串。
 */

type KeyFile = Record<string, string>;

function keysFile(): string {
  return path.join(paths.secrets, 'model-keys.json');
}

function readAll(): KeyFile {
  try {
    const raw = JSON.parse(fs.readFileSync(keysFile(), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string' && v)) as KeyFile;
  } catch {
    return {};
  }
}

function writeAll(keys: KeyFile): void {
  fs.mkdirSync(paths.secrets, { recursive: true, mode: 0o700 });
  const file = keysFile();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  // 文件早先就存在、权限宽的话 rename 不会收紧它
  fs.chmodSync(file, 0o600);
}

const legacyAccount = (id: string): string => `model:${id}`;

export function readModelKey(id: string): string | null {
  const own = readAll()[id];
  if (own) return own;
  // 旧版本存进钥匙串的。空的（就是上面那个坑存出来的）当没有
  try {
    return getPassword(legacyAccount(id)) || null;
  } catch {
    return null;
  }
}

/** 空字符串等于「删掉这个 key」，不是「存一个空 key」 */
export function writeModelKey(id: string, key: string): void {
  const k = key.trim();
  const all = readAll();
  if (k) all[id] = k;
  else delete all[id];
  writeAll(all);
  // 钥匙串里那份旧的（多半是空的）一并清掉：同一个 key 两处各存一份，改了一处另一处就成了陈年秘密
  try { deletePassword(legacyAccount(id)); } catch { /* 没有钥匙串也没关系 */ }
}

export function deleteModelKey(id: string): void {
  const all = readAll();
  if (id in all) {
    delete all[id];
    writeAll(all);
  }
  try { deletePassword(legacyAccount(id)); } catch { /* 同上 */ }
}
