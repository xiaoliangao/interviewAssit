import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createBackup,
  forgetProvider,
  openDb,
  readProviderConfig,
  readProviderKey,
  saveProviderConfig,
  saveProviderKey,
  type Db,
} from '@assit/core';

/**
 * 模型 API key 存在 App 数据里（2026-10-04 用户要求，不进系统钥匙串）。
 *
 * 要证的是「存得上、读得回、只有自己能读、不跟着别的东西出去」：
 * providers.yaml 里没有它（人会去看、会贴给别人），备份包里没有它，文件权限是 0600。
 */

let dir: string;
let out: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-keystore-'));
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-keystore-out-'));
  process.env.ASSIT_DATA_DIR = dir;
  db = openDb();
});
afterEach(() => {
  db.close();
  delete process.env.ASSIT_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(out, { recursive: true, force: true });
});

// 用一个不会和真实 key 撞上的 id：读的时候文件里没有会回头看钥匙串里的旧 key
const ID = `cv-test-${process.pid}`;
const KEY = 'sk-test-0123456789abcdef';

describe('模型 key 存在 App 数据里', () => {
  it('存得上、读得回；文件只有自己能读', () => {
    saveProviderKey(ID, `  ${KEY}  `);
    expect(readProviderKey(ID)).toBe(KEY);
    const file = path.join(dir, 'secrets', 'model-keys.json');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  });

  it('不进 providers.yaml', () => {
    saveProviderConfig({ version: 1, providers: [{ id: ID, label: 'x', protocol: 'openai', base_url: 'https://api.example.com/v1', model: 'm', enabled: true, accepts_private: false, accepts_recordings: false }] } as never);
    saveProviderKey(ID, KEY);
    expect(fs.readFileSync(path.join(dir, 'config', 'providers.yaml'), 'utf8')).not.toContain(KEY);
    expect(readProviderConfig().providers[0]!.id).toBe(ID);
  });

  it('不跟着备份走', async () => {
    saveProviderKey(ID, KEY);
    const dest = path.join(out, 'bk');
    await createBackup(dest, { db });
    const hits: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (fs.readFileSync(p).includes(KEY)) hits.push(path.relative(dest, p));
      }
    };
    walk(dest);
    expect(hits).toEqual([]);
  });

  it('空字符串 = 删掉；删接入点时 key 一起删', () => {
    saveProviderKey(ID, KEY);
    saveProviderKey(ID, '');
    expect(readProviderKey(ID)).toBeNull();
    saveProviderKey(ID, KEY);
    forgetProvider(ID);
    expect(readProviderKey(ID)).toBeNull();
  });
});
