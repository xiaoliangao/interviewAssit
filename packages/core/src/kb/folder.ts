import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import type { Db } from '../db/index.js';
import { writeFileAtomic } from '../util/atomic.js';
import { paths } from '../util/paths.js';
import {
  BadKbFolder, customKbRoot, ensureKb, KB_FILES, kbExists, kbPaths, kbRoot,
} from './layout.js';
import { syncKb } from './pages.js';

/**
 * 知识库用哪个文件夹（2026-10-05 用户：「选择本机的某个文件夹作为知识库，后续更新读取都是读这个文件夹，
 * 不增加 app 的负担，用户没有的话初始化就按照 karpathy 的模版初始化」）。
 *
 * 选的那一刻做三件事：记下来（`config/kb.yaml`）、补齐 llm-wiki 的骨架（只补缺的）、重建索引。
 * 索引整个重建，不是在旧的上面同步：两个文件夹里同名的 `raw/笔记.md` 是两份东西，按路径认会认错；
 * 还没确认的整理建议是对着旧文件夹的页面写的，一并作废。
 */

export interface KbFolderInfo {
  /** 文件夹的名字（不给完整路径：界面上不出现文件系统路径） */
  name: string;
  /** 你选过的文件夹；false = 数据目录里的默认位置 */
  custom: boolean;
  /** 选过的文件夹现在找不到 */
  missing: boolean;
  /** 在用的规则文件名（AGENTS.md / CLAUDE.md / RULES.md），还没有是 null */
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
    schema: !missing && kbExists() ? path.basename(kbPaths.rules) : null,
  };
}

export interface ChooseKbFolderResult {
  folder: KbFolderInfo;
  /** 这一次补上的模板文件（新文件夹就是整套骨架；已有的 llm-wiki 可能一个都不用补） */
  created: string[];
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
    throw new BadKbFolder('不能把整个磁盘或个人文件夹作为知识库。请新建或选择一个专门的文件夹');
  }
  const data = path.resolve(paths.data);
  const inside = (a: string, b: string): boolean => a === b || a.startsWith(b + path.sep);
  if (abs !== path.resolve(paths.kb) && (inside(abs, data) || inside(data, abs))) {
    throw new BadKbFolder('这个文件夹里有 App 自己的数据，不能作为知识库。请新建或选择另一个文件夹');
  }
  return abs;
}

/** null = 改回数据目录里的默认位置 */
export function chooseKbFolder(db: Db, dir: string | null): ChooseKbFolderResult {
  const target = dir === null ? null : check(dir);
  const next = target === null || target === path.resolve(paths.kb) ? null : target;
  const before = kbRoot();
  if (next === null) fs.rmSync(paths.kbConfig, { force: true });
  else writeFileAtomic(paths.kbConfig, YAML.stringify({ root: next }));

  if (path.resolve(kbRoot()) !== path.resolve(before)) {
    db.transaction(() => {
      db.prepare("UPDATE kb_proposals SET status='discarded', settled_at=datetime('now') WHERE status='pending'").run();
      db.prepare('DELETE FROM kb_pages').run();
      db.prepare('DELETE FROM kb_raw').run();
    })();
  }

  const files = [KB_FILES.schema, KB_FILES.claude, KB_FILES.index, KB_FILES.log, 'raw', 'wiki'];
  const had = new Set(files.filter((f) => fs.existsSync(path.join(kbRoot(), f))));
  ensureKb();
  const created = files.filter((f) => !had.has(f) && fs.existsSync(path.join(kbRoot(), f)));
  const r = syncKb(db);
  return { folder: kbFolderInfo(), created, pages: r.pages, raws: r.raws };
}
