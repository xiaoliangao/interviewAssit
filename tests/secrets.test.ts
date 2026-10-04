import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createBackup,
  deleteSecret,
  forgetProvider,
  getSecret,
  mailStatus,
  openDb,
  readProviderConfig,
  readProviderKey,
  saveMailAccount,
  saveProviderConfig,
  saveProviderKey,
  secretsFile,
  setSecret,
  useLegacyKeychain,
  type Db,
  type LegacyKeychain,
} from '@assit/core';

/**
 * 用户的密钥都记在一个 JSON 文件里（2026-10-04 用户要求，不用系统钥匙串）：模型 key、邮箱密码、GitHub 令牌。
 *
 * 要证的是「存得上、读得回、只有自己能读、不跟着别的东西出去」，以及搬家：
 * 钥匙串里的旧条目、白天那一版的 model-keys.json，读的那一下搬进来、旧的删掉。
 * 钥匙串是假的 —— 测试不碰真钥匙串。
 */

let dir: string;
let out: string;
let db: Db;
let chain: Map<string, string>;
const fakeChain = (): LegacyKeychain => ({
  read: (a) => chain.get(a) || null,
  remove: (a) => { chain.delete(a); },
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-secrets-'));
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-secrets-out-'));
  process.env.ASSIT_DATA_DIR = dir;
  chain = new Map();
  useLegacyKeychain(fakeChain());
  db = openDb();
});
afterEach(() => {
  db.close();
  useLegacyKeychain(null);
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(out, { recursive: true, force: true });
});

const KEY = 'sk-test-0123456789abcdef';
const all = (): Record<string, string> => JSON.parse(fs.readFileSync(secretsFile(), 'utf8'));

describe('一个文件记全部密钥', () => {
  it('模型 key、邮箱密码、GitHub 令牌都在同一个文件里；文件只有自己能读', () => {
    saveProviderKey('oai', `  ${KEY}  `);
    saveMailAccount(db, { user: 'me@qq.com', host: 'imap.qq.com', password: 'mail-pw' });
    setSecret('github:pat', 'ghp_x');
    expect(all()).toEqual({ 'model:oai': KEY, 'me@qq.com': 'mail-pw', 'github:pat': 'ghp_x' });
    expect(readProviderKey('oai')).toBe(KEY);
    expect(mailStatus(db).hasPassword).toBe(true);
    expect(secretsFile()).toBe(path.join(dir, 'secrets', 'secrets.json'));
    expect(fs.statSync(secretsFile()).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(secretsFile())).mode & 0o777).toBe(0o700);
  });

  it('不进 providers.yaml', () => {
    saveProviderConfig({ version: 1, providers: [{ id: 'oai', label: 'x', protocol: 'openai', base_url: 'https://api.example.com/v1', model: 'm', enabled: true, accepts_private: false, accepts_recordings: false }] } as never);
    saveProviderKey('oai', KEY);
    expect(fs.readFileSync(path.join(dir, 'config', 'providers.yaml'), 'utf8')).not.toContain(KEY);
    expect(readProviderConfig().providers[0]!.id).toBe('oai');
  });

  it('不跟着备份走', async () => {
    saveProviderKey('oai', KEY);
    setSecret('me@qq.com', 'mail-pw-unique-123');
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const hits: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (fs.readFileSync(p).includes(KEY) || fs.readFileSync(p).includes('mail-pw-unique-123')) hits.push(path.relative(dest, p));
      }
    };
    walk(dest);
    expect(hits).toEqual([]);
  });

  it('空字符串 = 删掉；删接入点时 key 一起删；邮箱密码不修剪首尾空格', () => {
    saveProviderKey('oai', KEY);
    saveProviderKey('oai', '');
    expect(readProviderKey('oai')).toBeNull();
    saveProviderKey('oai', KEY);
    forgetProvider('oai');
    expect(readProviderKey('oai')).toBeNull();
    setSecret('me@qq.com', ' pw with space ');
    expect(getSecret('me@qq.com')).toBe(' pw with space ');
    expect(deleteSecret('me@qq.com')).toBe(true);
    expect(getSecret('me@qq.com')).toBeNull();
  });
});

describe('搬家：旧地方的密钥读一次就搬进文件，旧的删掉', () => {
  it('钥匙串里的旧条目：读到就搬，钥匙串里删掉；空的当没有', () => {
    chain.set('model:oai', KEY);
    chain.set('me@qq.com', '');
    expect(readProviderKey('oai')).toBe(KEY);
    expect(all()['model:oai']).toBe(KEY);
    expect(chain.has('model:oai')).toBe(false);
    expect(getSecret('me@qq.com')).toBeNull();
  });

  it('存新值时把钥匙串里那份旧的清掉', () => {
    chain.set('github:pat', 'ghp_old');
    setSecret('github:pat', 'ghp_new');
    expect(chain.has('github:pat')).toBe(false);
    expect(getSecret('github:pat')).toBe('ghp_new');
  });

  it('白天那一版的 model-keys.json：并进来、旧文件删掉', () => {
    fs.mkdirSync(path.join(dir, 'secrets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'secrets', 'model-keys.json'), JSON.stringify({ oai: KEY }));
    expect(readProviderKey('oai')).toBe(KEY);
    expect(fs.existsSync(path.join(dir, 'secrets', 'model-keys.json'))).toBe(false);
    expect(all()['model:oai']).toBe(KEY);
  });
});

describe('测试碰不到真的密钥文件', () => {
  it('没指临时数据目录就当场报错，不安静地读写', () => {
    delete process.env.ASSIT_DATA_DIR;
    try {
      expect(() => getSecret('model:oai')).toThrow(/ASSIT_DATA_DIR/);
      expect(() => setSecret('model:oai', KEY)).toThrow(/ASSIT_DATA_DIR/);
    } finally {
      process.env.ASSIT_DATA_DIR = dir;
    }
  });
});
