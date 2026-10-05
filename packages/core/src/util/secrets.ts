import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.js';

/**
 * 用户的密钥都记在一个文件里：`<数据目录>/secrets/secrets.json`（2026-10-04 用户要求：「相关的密钥、key 之类的
 * 都不进 keychain，用一个 json 文件专门记录」）。模型 API key、邮箱密码、GitHub 令牌都在这里。
 *
 * 改之前走系统钥匙串，而 `security add-generic-password … -w`（`-w` 在最后）会交互式问两遍：管道只喂一行，
 * 第二遍对不上，最后存进去一个**空密码、照样退出 0** —— 设置页说已保存，请求却不带鉴权。用户的决定是不用钥匙串。
 *
 * 放法守住原来那条理由（「data/ 会被备份、被同步、被打包发给别人」）：
 * - **不放 config/**：config/ 进备份（backup.ts 的 ROOTS），secrets/ 不进 —— `tests/secrets.test.ts` 拿备份包逐个文件找
 * - 目录 0700、文件 0600；先写临时文件再改名，写到一半崩了不留半个文件
 * - 数据库和 providers.yaml 里只存引用名（`model:<id>`、邮箱地址、`github:pat`），不存值
 *
 * 搬家：文件里没有、而旧地方有的，读的那一下搬进来并把旧的删掉 —— 旧地方是系统钥匙串（service `assit-interview`）
 * 和 2026-10-04 白天那一版的 `secrets/model-keys.json`。空的（就是上面那个坑存出来的）当没有。
 */

type Store = Record<string, string>;

const LEGACY_SERVICE = 'assit-interview';

/** 读旧钥匙串用的那一下。做成可注入的：测试不碰真钥匙串 */
export interface LegacyKeychain {
  read(account: string): string | null;
  remove(account: string): void;
}

const macKeychain: LegacyKeychain = {
  read(account) {
    // 测试不碰真钥匙串（读到就会搬家、把那一项删掉）
    if (process.platform !== 'darwin' || process.env.VITEST) return null;
    try {
      const out = execFileSync('security', ['find-generic-password', '-a', account, '-s', LEGACY_SERVICE, '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return out.replace(/\n$/, '') || null;
    } catch {
      return null;
    }
  },
  remove(account) {
    if (process.platform !== 'darwin' || process.env.VITEST) return;
    try {
      execFileSync('security', ['delete-generic-password', '-a', account, '-s', LEGACY_SERVICE], { stdio: 'ignore' });
    } catch { /* 本来就没有 */ }
  },
};

let legacy: LegacyKeychain = macKeychain;

/** 测试注入；传 null 恢复默认 */
export function useLegacyKeychain(k: LegacyKeychain | null): void {
  legacy = k ?? macKeychain;
}

export function secretsFile(): string {
  // 测试里没指临时数据目录就碰密钥文件 = 碰的是用户真的那一份（2026-10-04 真出过一次：一个只读的测试顺手触发了搬家）。
  // 当场报错，不让它安静地读写
  if (process.env.VITEST && !process.env.ASSIT_DATA_DIR) {
    throw new Error('测试在碰真实的密钥文件：先把 ASSIT_DATA_DIR 指到临时目录');
  }
  return path.join(paths.secrets, 'secrets.json');
}

function readStore(): Store {
  const file = secretsFile();
  let store: Store = {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (raw && typeof raw === 'object') {
      store = Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string' && v)) as Store;
    }
  } catch { /* 还没有这个文件 */ }
  // 白天那一版只存模型 key 的文件：并进来、删掉
  const old = path.join(paths.secrets, 'model-keys.json');
  if (fs.existsSync(old)) {
    try {
      const prev = JSON.parse(fs.readFileSync(old, 'utf8')) as Record<string, unknown>;
      for (const [id, v] of Object.entries(prev)) {
        if (typeof v === 'string' && v && !store[`model:${id}`]) store[`model:${id}`] = v;
      }
      writeStore(store);
      fs.rmSync(old, { force: true });
    } catch { /* 读不了就留着，下次再试 */ }
  }
  return store;
}

function writeStore(store: Store): void {
  const file = secretsFile();
  fs.mkdirSync(paths.secrets, { recursive: true, mode: 0o700 });
  fs.chmodSync(paths.secrets, 0o700);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}

export function getSecret(account: string): string | null {
  const store = readStore();
  if (store[account]) return store[account]!;
  const old = legacy.read(account);
  if (!old) return null;
  store[account] = old;
  writeStore(store);
  legacy.remove(account);
  return old;
}

/**
 * 只看密钥文件、不回头翻旧钥匙串。个人资料里只存本机的那几项（证件号码…）从来没进过钥匙串，
 * 每读一次个人资料就为它们各起一个 `security` 子进程是白跑
 */
export function getStoredSecret(account: string): string | null {
  return readStore()[account] ?? null;
}

/** 一次写几项、只写密钥文件（同上，这几项和旧钥匙串无关）。空字符串等于删掉 */
export function setStoredSecrets(entries: Record<string, string>): void {
  const store = readStore();
  let changed = false;
  for (const [k, v] of Object.entries(entries)) {
    if (v.trim()) { if (store[k] !== v) { store[k] = v; changed = true; } }
    else if (k in store) { delete store[k]; changed = true; }
  }
  if (changed) writeStore(store);
}

/** 空字符串等于「删掉」，不是「存一个空值」 */
export function setSecret(account: string, value: string): void {
  // 只判空，不修剪：邮箱密码首尾的空格可能就是密码的一部分（模型 key 由 keystore 自己修剪）
  const store = readStore();
  if (value.trim()) store[account] = value;
  else delete store[account];
  writeStore(store);
  // 钥匙串里那份旧的一并清掉：同一个秘密两处各存一份，改了一处另一处就成了陈年秘密
  legacy.remove(account);
}

export function deleteSecret(account: string): boolean {
  const store = readStore();
  const had = account in store;
  if (had) {
    delete store[account];
    writeStore(store);
  }
  legacy.remove(account);
  return had;
}
