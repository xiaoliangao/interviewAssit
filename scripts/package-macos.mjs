// @ts-check
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

/**
 * 把 macOS 外壳打成一个能双击的 `ChapterVerse.app`。
 *
 *     node scripts/package-macos.mjs [输出目录]
 *
 * 目标是「双击能开」，不是「上架」——不签名、不公证。Gatekeeper 会拦一次，
 * 右键「打开」即可。
 *
 * 难点只有一个：**sidecar 是 TypeScript，而 .app 里没有 pnpm、没有 node_modules。**
 * 做法是把它连同 core、contract、zod、yaml、imapflow 一起 esbuild 成单文件，
 * 再随包带一个 node 二进制和一份 better-sqlite3 的 `.node`。
 *
 * 三件事值得写下来：
 *
 * - **带的是跑这个脚本的那个 node**（`process.execPath`）。原生模块按 ABI 编译，
 *   随便挑一个 node 版本就可能和 `.node` 对不上 —— 而那个错误长得像
 *   「NODE_MODULE_VERSION 127 vs 130」，不像「你带错了 node」
 * - **`.node` 不进 bundle，也不能进**：它要 dlopen 一个磁盘上的真实文件
 * - **vendor 整个带上**。`bossCityCode()` 是按 `<registry>/../boss-city-codes`
 *   找城市码表的，只带 employer-registry 会让它静默退化成空表
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(process.argv[2] ?? path.join(root, 'apps/macos/dist'));
const appDir = path.join(outDir, 'ChapterVerse.app');
const contents = path.join(appDir, 'Contents');
const macOS = path.join(contents, 'MacOS');
const resources = path.join(contents, 'Resources');

const APP_ID = 'dev.assit.interview';   // 和旧外壳一致：应用 ID 和数据目录保持兼容
const APP_NAME = 'Chapter & Verse';
/** 显示名里那个 & 在 plist 里必须是 `&amp;`。
 *  不转义的话 Info.plist 是一份坏 XML，而 macOS 对坏 plist 的反应不是报错，
 *  是悄悄退回用包文件名当应用名 —— 你只会觉得「改名没生效」。 */
const plistEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version ?? '0.0.0';

function run(bin, args, cwd = root) {
  execFileSync(bin, args, { cwd, stdio: 'inherit' });
}

function copyInto(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, dereference: true });
}

function mb(p) {
  const stat = fs.statSync(p);
  if (stat.isFile()) return stat.size;
  let n = 0;
  for (const e of fs.readdirSync(p, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) n += fs.statSync(path.join(e.parentPath ?? e.path, e.name)).size;
  }
  return n;
}

// ── ① sidecar 打成一个文件 ────────────────────────────────────────────────
//
// format=esm + createRequire 的 banner：better-sqlite3 加载原生模块走的是
// `require(<绝对路径>)`，那是运行时才知道的路径，打包器碰不了它。
// ESM 里没有 require，所以得自己补一个回去。
console.log('① 打 sidecar…');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(resources, 'sidecar'), { recursive: true });

const bundle = await esbuild.build({
  entryPoints: [path.join(root, 'apps/sidecar/src/index.ts')],
  outfile: path.join(resources, 'sidecar/sidecar.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: "import{createRequire as __cr}from'module';const require=__cr(import.meta.url);" },
  // 原生模块不进 bundle。它由 ASSIT_SQLITE_NATIVE_BINDING 指过去
  external: ['*.node'],
  logLevel: 'warning',
  metafile: false,
});
if (bundle.errors.length) process.exit(1);

// ── ② Swift 外壳 ────────────────────────────────────────────────────────
console.log('② 编 Swift 外壳（release）…');
let swiftLog = '';
try {
  // 不用 stdio:inherit：编不过时 swift 会把整条 swift-frontend 命令行吐出来，
  // 几千字符，把下面那句真正有用的话冲得看不见
  swiftLog = execFileSync('swift', ['build', '-c', 'release'],
    { cwd: path.join(root, 'apps/macos'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) {
  // 这一条值得单独认出来：macOS 26+ 的 SDK 把 `@State` 这些改成了宏，
  // 而实现它们的 libSwiftUIMacros.dylib **只随 Xcode 走**，
  // Command Line Tools 里没有。报错文本是「plugin for module 'SwiftUIMacros' not found」，
  // 看着像项目的问题，其实换台装了 Xcode 的机器就好了
  const plugins = '/Library/Developer/CommandLineTools/usr/lib/swift/host/plugins';
  const hasSwiftUIMacros = fs.existsSync(path.join(plugins, 'libSwiftUIMacros.dylib'));
  const clt = (() => {
    try { return execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim(); }
    catch { return '(xcode-select 也没有)'; }
  })();
  if (!hasSwiftUIMacros && clt.includes('CommandLineTools')) {
    console.error(`
Swift 编不过：这台机器上只有 Command Line Tools，而当前 SDK 的 SwiftUI
把 @State / @Binding 这些实现成了宏，宏插件（SwiftUIMacros）只随 Xcode 分发。

  当前工具链  ${clt}

装上 Xcode 再把工具链切过去：
  xcode-select --install 不够，要装完整的 Xcode
  sudo xcode-select -s /Applications/Xcode.app

和这个仓库的代码无关 —— 任何一个用了 @State 的四行 SwiftUI 文件都编不过。
`);
  } else {
    const out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
    console.error(out.split('\n').filter((l) => /error:/.test(l)).slice(0, 12).join('\n') || out.slice(0, 2000));
  }
  process.exit(1);
}
if (swiftLog.trim()) console.log(swiftLog.trim().split('\n').slice(-1)[0]);
const built = execFileSync('swift', ['build', '-c', 'release', '--show-bin-path'], {
  cwd: path.join(root, 'apps/macos'), encoding: 'utf8',
}).trim();

// ── ③ 拼 .app ───────────────────────────────────────────────────────────
console.log('③ 拼 .app…');
fs.mkdirSync(macOS, { recursive: true });
copyInto(path.join(built, 'ChapterVerse'), path.join(macOS, 'ChapterVerse'));
fs.chmodSync(path.join(macOS, 'ChapterVerse'), 0o755);
// 本机转写的小工具（系统语音识别）。放在外壳旁边：外壳按「自己旁边那份」指给 core，
// 开发期的 .build/debug 也是这个布局。少了它转写会退回去找 whisper —— 不报错，只是突然要用户装几个 GB
copyInto(path.join(built, 'cv-transcribe'), path.join(macOS, 'cv-transcribe'));
fs.chmodSync(path.join(macOS, 'cv-transcribe'), 0o755);

// 带上跑这个脚本的那个 node —— 和下面那份 .node 的 ABI 必须是一对
copyInto(process.execPath, path.join(resources, 'node'));
fs.chmodSync(path.join(resources, 'node'), 0o755);

// 从 sidecar 那边解析 better-sqlite3 —— 仓库根的 node_modules 里没有它
// （pnpm 不提升，它只是 core 和 sidecar 的依赖）。而且不能直接
// require.resolve 那个 .node：package.json 的 exports 不放行子路径
const bindingProbe = `
const {createRequire}=require('module');
const r=createRequire(${JSON.stringify(path.join(root, 'apps/sidecar/package.json'))});
const p=require('path');
process.stdout.write(p.resolve(p.dirname(r.resolve('better-sqlite3')),'../build/Release/better_sqlite3.node'));
`;
const binding = execFileSync(process.execPath, ['-e', bindingProbe], { encoding: 'utf8' }).trim();
if (!fs.existsSync(binding)) {
  console.error(`找不到 better-sqlite3 的原生绑定：${binding}\n先跑一次 pnpm install`);
  process.exit(1);
}
copyInto(binding, path.join(resources, 'sidecar/better_sqlite3.node'));

// 图标：`.icns` 现画不进 git，**但源图 apps/macos/AppIcon.png 进**。
// 这条规矩 2026-09-22 变了半句：以前图标是 Core Graphics 画出来的，产物纯粹是派生物；
// 现在源是一张位图，代码重算不出来，不入库就等于构建依赖一个别人拿不到的文件。
run('swift', [path.join(root, 'scripts/make-icon.swift'), path.join(resources, 'ChapterVerse.icns')]);

// vendor 整个带：城市码表是按注册表目录的相对位置找的
copyInto(path.join(root, 'vendor/employer-registry'), path.join(resources, 'vendor/employer-registry'));
copyInto(path.join(root, 'vendor/boss-city-codes'), path.join(resources, 'vendor/boss-city-codes'));

// Info.plist。权限只有两条，都只为模拟面试的「开口说」（Dictation.swift）。
//
// 这里以前一条权限都没有，注释写着「这个工具不录音，所以连
// NSMicrophoneUsageDescription 都不需要」。那句话现在只对了一半：
// §8.5 挡的是**录真实面试**（音频里有对方的声音，存档需要对方同意），
// 而模拟面试你是一个人对着机器说 —— 没有第二个人，也没有音频留下来：
// 麦克风缓冲只喂给本机识别器，一个字节都不写盘，进库的只有你确认过的文字。
//
// 「要的权限越少越像它自称的样子」这条判断本身没变，所以就这两条，
// 而且语音识别那条只在本机模型可用时才走得通（见 Dictation.swift）
fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleExecutable</key><string>ChapterVerse</string>
  <key>CFBundleIconFile</key><string>ChapterVerse</string>
  <key>CFBundleIconName</key><string>ChapterVerse</string>
  <key>CFBundleIdentifier</key><string>${APP_ID}</string>
  <key>CFBundleName</key><string>${plistEscape(APP_NAME)}</string>
  <key>CFBundleDisplayName</key><string>${plistEscape(APP_NAME)}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>模拟面试时把你说的话转成文字。音频不保存，进库的只有你确认过的文字。</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>模拟面试时把你说的话转成文字，只用本机识别 —— 你答的内容不会送到别人的服务器上。</string>
</dict>
</plist>
`);
fs.writeFileSync(path.join(contents, 'PkgInfo'), 'APPL????');

// ── ④ 说清楚它带了什么 ──────────────────────────────────────────────────
const nodeVersion = execFileSync(process.execPath, ['-v'], { encoding: 'utf8' }).trim();
const size = (n) => `${(n / 1048576).toFixed(1)}MB`;
console.log(`
打好了：${path.relative(process.cwd(), appDir)}   共 ${size(mb(appDir))}

  外壳        ${size(mb(path.join(macOS, 'ChapterVerse')))}
  转写工具    ${size(mb(path.join(macOS, 'cv-transcribe')))}   识别模型由系统管理，不在包里
  node        ${size(mb(path.join(resources, 'node')))}   ${nodeVersion}
  sidecar.js  ${size(mb(path.join(resources, 'sidecar/sidecar.js')))}
  原生绑定    ${size(mb(path.join(resources, 'sidecar/better_sqlite3.node')))}
  图标        ${size(mb(path.join(resources, 'ChapterVerse.icns')))}

验一下（它会真起 sidecar、真开库）：
  ${path.relative(process.cwd(), path.join(macOS, 'ChapterVerse'))} --ui-check

没签名，第一次双击会被 Gatekeeper 拦下 —— 右键「打开」放行一次就好。
数据目录：打包后不再看仓库里的 data/，默认落在 ~/.assit-interview/data；
要指到别处就写 ~/.assit-interview/config.json 里的 dataDir。
`);
