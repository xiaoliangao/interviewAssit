import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import type { Db } from '../db/index.js';
import { writeFileAtomic } from '../util/atomic.js';
import { paths } from '../util/paths.js';
import { BadKbFolder, customKbRoot, kbExists, kbPaths, kbRoot } from './layout.js';
import { syncKb } from './pages.js';

/**
 * 知识库用哪个文件夹。知识库是你自己在本地维护的（2026-10-07），App 只记下选的是哪个、读它 ——
 * 选一个空文件夹也不往里补任何东西。
 *
 * 选的那一刻做两件事：记下来（`config/kb.yaml`，App 自己的配置）、重建索引。
 * 索引整个重建，不是在旧的上面同步：两个文件夹里同名的 `raw/笔记.md` 是两份东西，按路径认会认错
 */

export interface KbFolderInfo {
  /** 文件夹的名字（不给完整路径：界面上不出现文件系统路径） */
  name: string;
  /** 你选过的文件夹；false = 数据目录里的默认位置 */
  custom: boolean;
  /** 选过的文件夹现在找不到 */
  missing: boolean;
  /** 规则文件名（AGENTS.md / CLAUDE.md / RULES.md），没有是 null */
  schema: string | null;
}

export function kbFolderInfo(): KbFolderInfo {
  const custom = customKbRoot();
  const root = kbRoot();
  const missing = Boolean(custom && !fs.existsSync(custom));
  return {
    name: path.basename(root),
    custom: Boolean(custom),
    missing,
    schema: !missing && fs.existsSync(kbPaths.rules) ? path.basename(kbPaths.rules) : null,
  };
}

export interface ChooseKbFolderResult {
  folder: KbFolderInfo;
  pages: number;
  raws: number;
}

/**
 * 选错了会出事的几种文件夹，选的时候就拦：
 *  - 根目录、家目录：wiki/ 之外的文本文件都算资料，选家目录等于把整个家目录当资料扫
 *  - 数据目录本身、它的上级、它里面（除了默认的 kb/）：资料扫描会扫到个人资料、密钥文件
 */
function check(dir: string): string {
  if (!path.isAbsolute(dir)) throw new BadKbFolder('请选择一个文件夹');
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new BadKbFolder('这不是一个文件夹');
  const home = path.resolve(os.homedir());
  if (abs === path.parse(abs).root || abs === home) {
    throw new BadKbFolder('不能把整个磁盘或个人文件夹作为知识库。请选择存放笔记的那个文件夹');
  }
  const data = path.resolve(paths.data);
  const inside = (a: string, b: string): boolean => a === b || a.startsWith(b + path.sep);
  if (abs !== path.resolve(paths.kb) && (inside(abs, data) || inside(data, abs))) {
    throw new BadKbFolder('这个文件夹里有 App 自己的数据，不能作为知识库。请选择另一个文件夹');
  }
  return abs;
}

export function chooseKbFolder(db: Db, dir: string): ChooseKbFolderResult {
  const target = check(dir);
  const before = kbRoot();
  if (target === path.resolve(paths.kb)) fs.rmSync(paths.kbConfig, { force: true });
  else writeFileAtomic(paths.kbConfig, YAML.stringify({ root: target }));

  if (path.resolve(kbRoot()) !== path.resolve(before)) {
    db.transaction(() => {
      db.prepare('DELETE FROM kb_pages').run();
      db.prepare('DELETE FROM kb_raw').run();
    })();
  }
  const r = kbExists() ? syncKb(db) : { pages: 0, raws: 0 };
  return { folder: kbFolderInfo(), pages: r.pages, raws: r.raws };
}
