import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDir, paths } from '../util/paths.js';

/**
 * 上传一个压缩包当作「仓库」来解析。
 *
 * 什么时候需要它：代码不在 GitHub 上（公司内网 GitLab、老项目、课程作业、
 * 只剩一个压缩包的毕设）。这类代码恰恰是简历上最值钱的那部分。
 *
 * **但它和 git 仓库不是一回事，界面上必须说清楚：**
 * 压缩包没有提交历史，所以**做不了归因** —— 「哪些代码是你写的」
 * 这个问题它回答不了。能得到的只有结构（模块怎么分、谁依赖谁）和解读。
 * 于是从它产出的候选主张，`boundary` 只能由你自己填。
 * 假装能归因（比如把整包算成你的）会直接导致简历上写着你没做过的事。
 *
 * 三道闸，都是安全而不是体验：
 *
 * 1. **20MB 上限。** 源码没有这么大；超了多半是打包时把 node_modules、
 *    构建产物或数据集一起塞了进来 —— 那些解析出来只有噪音。
 * 2. **解压路径逃逸检查（zip slip）。** 压缩包里的 `../../.ssh/authorized_keys`
 *    是一个真实存在了二十年的攻击。解到临时目录，逐个 realpath 核对，
 *    出界就整包拒绝。
 * 3. **软链一律删掉。** 一条指向 `/` 的软链会让后面的结构扫描走出沙箱。
 */

export const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;
/** 解压后的总大小上限。压缩炸弹的压缩比可以到 1000:1 */
const MAX_UNPACKED_BYTES = 400 * 1024 * 1024;
const MAX_ENTRIES = 40_000;

export class BadArchive extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'BadArchive';
  }
}

export interface ImportArchiveResult {
  name: string;
  localPath: string;
  files: number;
  bytes: number;
  /** 压缩包里最外层只有一个目录时，用的是那个目录 */
  strippedRoot: string | null;
}

function unpack(zip: string, into: string): void {
  // unzip 在 macOS / 多数 Linux 上都有；Windows 10+ 的 tar 是 bsdtar，认 zip。
  const tries: [string, string[]][] = [
    ['unzip', ['-q', '-o', zip, '-d', into]],
    ['tar', ['-xf', zip, '-C', into]],
  ];
  const errs: string[] = [];
  for (const [cmd, args] of tries) {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 120_000 });
    if (r.status === 0) return;
    errs.push(`${cmd}: ${(r.stderr || r.error?.message || '').trim().slice(0, 160)}`);
  }
  throw new BadArchive(`解压失败。\n  ${errs.join('\n  ')}`);
}

/** 逐项核对解压结果：不许越界、不许软链、不许炸弹。 */
function audit(root: string): { files: number; bytes: number } {
  const realRoot = fs.realpathSync(root);
  let files = 0;
  let bytes = 0;
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        // 一条指向仓库外的软链会让结构扫描走出沙箱。删掉，不是拒绝整包 ——
        // 软链在源码里很常见（node_modules/.bin），而它们对解析毫无价值。
        fs.rmSync(p, { force: true });
        continue;
      }
      const real = fs.realpathSync(p);
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
        throw new BadArchive(`压缩包里有指向目录外的路径（${e.name}），整包拒绝。`);
      }
      if (e.isDirectory()) {
        walk(p);
        continue;
      }
      files += 1;
      bytes += fs.statSync(p).size;
      if (files > MAX_ENTRIES) throw new BadArchive(`文件数超过 ${MAX_ENTRIES}，这不像一份源码。`);
      if (bytes > MAX_UNPACKED_BYTES) {
        throw new BadArchive('解压后体积过大（疑似压缩炸弹或打包了构建产物），已中止。');
      }
    }
  };
  walk(root);
  return { files, bytes };
}

/** 最外层只有一个目录时，把它当根 —— 压缩包几乎都是这个形状。 */
function stripSingleRoot(dir: string): string | null {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('__MACOSX'));
  if (entries.length === 1 && entries[0]!.isDirectory()) return entries[0]!.name;
  return null;
}

export function importArchive(zipPath: string, opts: { name?: string } = {}): ImportArchiveResult {
  const zip = path.resolve(zipPath);
  if (!fs.existsSync(zip)) throw new BadArchive(`文件不存在：${zip}`);
  const size = fs.statSync(zip).size;
  if (size > MAX_ARCHIVE_BYTES) {
    throw new BadArchive(
      `压缩包 ${(size / 1024 / 1024).toFixed(1)}MB，超过 20MB 上限。\n` +
        '  源码没有这么大 —— 多半是把 node_modules、构建产物或数据集一起打了进去，' +
        '而那些解析出来只有噪音。去掉它们再打一次包。',
    );
  }
  if (!/\.(zip|tar\.gz|tgz)$/i.test(zip)) {
    throw new BadArchive('只认 .zip / .tar.gz —— 别的格式各平台解压工具不一致，容易在别人机器上炸。');
  }

  const name = (opts.name?.trim() || path.basename(zip).replace(/\.(zip|tar\.gz|tgz)$/i, ''))
    .replace(/[/\\:*?"<>|]/g, '_');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-unzip-'));
  try {
    unpack(zip, tmp);
    const { files, bytes } = audit(tmp);
    if (files === 0) throw new BadArchive('压缩包里没有文件。');

    const stripped = stripSingleRoot(tmp);
    const src = stripped ? path.join(tmp, stripped) : tmp;
    const dest = path.join(paths.clonesDir, '_archives', name);
    if (fs.existsSync(dest)) {
      throw new BadArchive(`已经导入过同名的包：${name}。先在列表里移除它，或者换个名字。`);
    }
    ensureDir(path.dirname(dest));
    fs.cpSync(src, dest, { recursive: true });
    return { name, localPath: dest, files, bytes, strippedRoot: stripped };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
