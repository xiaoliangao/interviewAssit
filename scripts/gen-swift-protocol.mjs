// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/**
 * 从 IpcProtocol 生成 Swift 的 Codable 类型。
 *
 * 为什么要生成而不是手写：外壳换成 Swift 之后，调用边界从 TypeScript 的编译期
 * 检查变成了一层 JSON。手抄类型的下场 core 里已经演过一遍 —— preload 抄了 69 个
 * interface，19 个漂移，而漂移不报错，只是让界面静默看不见某些字段。
 * 生成的好处是 core 改了类型，Swift 侧直接编译失败。
 *
 * 只生成传入通道可达的那些类型。增量迁移时不必一次性把 142 个通道都翻过去。
 *
 *   node scripts/gen-swift-protocol.mjs <输出.swift> [通道名...]
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [outFile, ...wanted] = process.argv.slice(2);
if (!outFile) {
  console.error('用法: node scripts/gen-swift-protocol.mjs <输出.swift> [通道名...]');
  process.exit(1);
}

const configPath = path.join(root, 'packages/core/tsconfig.json');
const cfg = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (d) => {
    throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  },
});
if (!cfg) throw new Error('读不到 packages/core/tsconfig.json');

const program = ts.createProgram({ rootNames: cfg.fileNames, options: cfg.options });
const checker = program.getTypeChecker();

const protoFile = program.getSourceFile(path.join(root, 'packages/core/src/protocol/index.ts'));
if (!protoFile) throw new Error('找不到 protocol/index.ts');

/** @type {ts.InterfaceDeclaration | undefined} */
let protoDecl;
protoFile.forEachChild((n) => {
  if (ts.isInterfaceDeclaration(n) && n.name.text === 'IpcProtocol') protoDecl = n;
});
if (!protoDecl) throw new Error('找不到 IpcProtocol');

const protoType = checker.getTypeAtLocation(protoDecl);

// ── TS 类型 → Swift 类型 ─────────────────────────────────────────────
/** 已生成的具名类型：名字 → Swift 源码 */
const emitted = new Map();
/** 正在生成中的，防同名递归打转 */
const inflight = new Set();

const PRIMS = new Map([
  [ts.TypeFlags.String, 'String'],
  [ts.TypeFlags.Number, 'Double'],
  [ts.TypeFlags.Boolean, 'Bool'],
  [ts.TypeFlags.BooleanLiteral, 'Bool'],
]);

function swiftName(s) {
  return s.replace(/[^A-Za-z0-9]/g, '_').replace(/^(\d)/, '_$1');
}

/**
 * 把一个 Swift 类型名压成能拼进标识符的形式。
 *
 * 不能只是把方括号删掉 —— `[String]` 和 `String` 删完一样，
 * 于是 `Tristate<string[]>` 和 `Tristate<string>` 又撞回同一个名字。
 */
function mangle(sw) {
  const t = sw.trim();
  if (t.endsWith('?')) return `Opt${mangle(t.slice(0, -1))}`;
  const dict = /^\[String:\s*(.+)\]$/.exec(t);
  if (dict) return `MapOf${mangle(dict[1])}`;
  const arr = /^\[(.+)\]$/.exec(t);
  if (arr) return `ArrayOf${mangle(arr[1])}`;
  return swiftName(t);
}

/**
 * 枚举 case 的名字。
 *
 * 不能用 swiftName —— 它把非 ASCII 全换成下划线，而这里的取值有一批是中文
 * （'实习' / '校招' / '社招'），换完三个都叫 `v___`，编译报重复声明。
 * Swift 的标识符本来就允许 Unicode 字母，原样留着即可。
 */
function caseName(v, i) {
  const id = String(v).replace(/[^\p{L}\p{N}_]/gu, '_');
  if (!id || /^_*$/.test(id)) return `case${i}`;
  const safe = /^[\p{N}]/u.test(id) ? `_${id}` : id;
  // 保留字要加反引号。可见性枚举的取值正好就叫 public / private
  return RESERVED.has(safe) ? `\`${safe}\`` : safe;
}

/** 字段名 → Swift 标识符。JSON 里的原名用 CodingKeys 保住 */
const RESERVED = new Set(['default', 'repeat', 'where', 'in', 'is', 'as', 'for', 'if', 'else',
  'return', 'class', 'struct', 'enum', 'protocol', 'extension', 'let', 'var', 'func', 'self',
  'operator', 'case', 'switch', 'guard', 'continue', 'break', 'public', 'private', 'internal',
  'static', 'import', 'init', 'deinit', 'throw', 'throws', 'try', 'catch', 'do', 'while',
  'true', 'false', 'nil', 'super', 'Self', 'Any', 'inout', 'associatedtype', 'typealias']);

function fieldName(s) {
  const n = s.replace(/[^A-Za-z0-9_]/g, '_');
  return RESERVED.has(n) ? `\`${n}\`` : n;
}

function isArray(t) {
  return Boolean(checker.isArrayType?.(t)) ||
    (t.symbol?.name === 'Array' && checker.getTypeArguments?.(t)?.length === 1);
}

function isRecord(t) {
  const idx = checker.getIndexInfoOfType?.(t, ts.IndexKind.String);
  return Boolean(idx) && checker.getPropertiesOfType(t).length === 0;
}

/**
 * 把一个 TS 类型转成 Swift 类型名，需要时顺带生成具名结构。
 * hint 是没有名字的对象字面量要用的名字。
 */
function toSwift(type, hint) {
  // null / undefined 从联合里摘出来，落到 Optional
  if (type.isUnion()) {
    const parts = type.types.filter(
      (t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)),
    );
    const nullable = parts.length !== type.types.length;

    // 全是字符串字面量 → Swift enum
    if (parts.length > 1 && parts.every((t) => t.isStringLiteral())) {
      const name = swiftName(hint);
      if (!emitted.has(name)) {
        const cases = parts.map((t, i) => {
          const v = /** @type {ts.StringLiteralType} */ (t).value;
          return `    case ${caseName(v, i)} = ${JSON.stringify(v)}`;
        });
        emitted.set(name,
          `/// 取值来自 core，改了这里就编译不过\npublic enum ${name}: String, Codable, Sendable, CaseIterable {\n${cases.join('\n')}\n}`);
      }
      return nullable ? `${name}?` : name;
    }
    if (parts.length === 1) {
      const inner = toSwift(parts[0], hint);
      return nullable ? `${inner.endsWith('?') ? inner : `${inner}?`}` : inner;
    }
    if (parts.length === 0) return 'JSONValue?';
    // 布尔的 true|false 会被拆成两个字面量
    if (parts.every((t) => t.flags & ts.TypeFlags.BooleanLiteral)) return nullable ? 'Bool?' : 'Bool';
    // 剩下的是对象联合之类，Swift 表达不了，交给通用 JSON 值
    return 'JSONValue?';
  }

  for (const [flag, name] of PRIMS) if (type.flags & flag) return name;
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return 'JSONValue?';
  if (type.isStringLiteral()) return 'String';
  if (type.isNumberLiteral()) return 'Double';

  if (isArray(type)) {
    const [el] = checker.getTypeArguments(/** @type {ts.TypeReference} */ (type));
    return `[${toSwift(el, `${hint}Item`)}]`;
  }
  if (isRecord(type)) {
    const idx = checker.getIndexInfoOfType(type, ts.IndexKind.String);
    return `[String: ${toSwift(idx.type, `${hint}Value`)}]`;
  }

  // 具名 interface / type，或匿名对象字面量
  const sym = type.aliasSymbol ?? type.getSymbol();
  let declName = sym && sym.name !== '__type' && sym.name !== '__object' ? sym.name : null;

  // TS 的工具类型不是「类型的名字」—— `Partial<Record<ScoreDimension, Component>>`
  // 的 aliasSymbol 叫 Partial，照搬会生成一个名叫 Partial 的结构体。
  // 这类东西展开后键是字面量、值同型，本质就是个映射，直接出字典
  const UTILITY = new Set(['Partial', 'Required', 'Readonly', 'Record', 'Pick', 'Omit', 'Mutable']);
  if (declName && UTILITY.has(declName)) {
    const props = checker.getPropertiesOfType(type);
    const valueTypes = new Set(
      props.map((pp) => {
        const d = pp.valueDeclaration ?? pp.declarations?.[0];
        return toSwift(checker.getTypeOfSymbolAtLocation(pp, d ?? protoDecl), `${hint}Value`).replace(/\?$/, '');
      }),
    );
    if (props.length > 0 && valueTypes.size === 1) return `[String: ${[...valueTypes][0]}]`;
    declName = null;
  }

  // 泛型实例化要带上类型参数，否则同名不同义 —— `Tristate<string>` 和
  // `Tristate<number>` 的符号名都是 Tristate，先生成的那个会把后来的顶掉，
  // 结果是 exp_years_min.value 被声明成 String 而运行时是数字。
  // 这个 bug 是靠 Swift 侧解码失败暴露出来的，TS 那边不会有任何迹象
  let suffix = '';
  if (declName) {
    const targs = type.aliasTypeArguments ?? checker.getTypeArguments?.(type) ?? [];
    if (targs.length) {
      suffix = 'Of' + targs.map((t) => mangle(toSwift(t, `${declName}Arg`))).join('And');
    }
  }
  const name = swiftName((declName ?? hint) + suffix);
  emitStruct(type, name);
  return name;
}

function emitStruct(type, name) {
  if (emitted.has(name) || inflight.has(name)) return;
  inflight.add(name);
  const props = checker.getPropertiesOfType(type);
  const lines = [];
  const keys = [];
  for (const p of props) {
    const decl = p.valueDeclaration ?? p.declarations?.[0];
    const pt = checker.getTypeOfSymbolAtLocation(p, decl ?? protoDecl);
    const optional = Boolean(p.flags & ts.SymbolFlags.Optional);
    let sw = toSwift(pt, `${name}_${p.name}`);
    if (optional && !sw.endsWith('?')) sw += '?';
    const fn = fieldName(p.name);
    lines.push(`    public let ${fn}: ${sw}`);
    keys.push([fn, p.name]);
  }
  // 显式构造器：可选字段默认 nil。没有它，构造一个只想设 limit 的 JobFilter
  // 得把十个参数一个不漏地写出来
  const initArgs = props.map((pp) => {
    const d = pp.valueDeclaration ?? pp.declarations?.[0];
    let sw = toSwift(checker.getTypeOfSymbolAtLocation(pp, d ?? protoDecl), `${name}_${pp.name}`);
    if (pp.flags & ts.SymbolFlags.Optional && !sw.endsWith('?')) sw += '?';
    return `${fieldName(pp.name)}: ${sw}${sw.endsWith('?') ? ' = nil' : ''}`;
  });
  const initBody = props.map((pp) => {
    const f = fieldName(pp.name);
    return `        self.${f} = ${f}`;
  });
  const ctor = props.length
    ? `\n\n    public init(${initArgs.join(', ')}) {\n${initBody.join('\n')}\n    }`
    : '\n\n    public init() {}';

  const needsKeys = keys.some(([fn, orig]) => fn.replace(/`/g, '') !== orig);
  const codingKeys = needsKeys
    ? `\n    enum CodingKeys: String, CodingKey {\n${keys
        .map(([fn, orig]) => `        case ${fn}${fn.replace(/`/g, '') !== orig ? ` = ${JSON.stringify(orig)}` : ''}`)
        .join('\n')}\n    }`
    : '';
  inflight.delete(name);
  emitted.set(name,
    `public struct ${name}: Codable, Sendable {\n${lines.join('\n')}${ctor}${codingKeys}\n}`);
}

// ── 遍历要的通道 ────────────────────────────────────────────────────
const channels = [];
for (const prop of checker.getPropertiesOfType(protoType)) {
  if (wanted.length && !wanted.includes(prop.name)) continue;
  const decl = prop.valueDeclaration ?? prop.declarations?.[0];
  const entry = checker.getTypeOfSymbolAtLocation(prop, decl ?? protoDecl);
  const paramsSym = checker.getPropertyOfType(entry, 'params');
  const resultSym = checker.getPropertyOfType(entry, 'result');
  if (!paramsSym || !resultSym) continue;

  const base = swiftName(prop.name.replace(/[:-](\w)/g, (_, c) => c.toUpperCase()));
  // 类型名用大驼峰，方法名用小驼峰 —— 不然 `func AppContext() -> AppContext`
  // 会和结构体的构造器撞名
  const cap = base[0].toUpperCase() + base.slice(1);
  const lower = base[0].toLowerCase() + base.slice(1);

  const paramsType = checker.getTypeOfSymbolAtLocation(paramsSym, decl);
  const tupleArgs = checker.getTypeArguments?.(/** @type {ts.TypeReference} */ (paramsType)) ?? [];
  const params = tupleArgs.map((t, i) => toSwift(t, `${cap}Arg${i}`));

  const resultType = checker.getTypeOfSymbolAtLocation(resultSym, decl);
  const isVoid = Boolean(resultType.flags & ts.TypeFlags.Void);
  const result = isVoid ? 'NoResult' : toSwift(resultType, `${cap}Result`);

  channels.push({ channel: prop.name, swift: lower, params, result });
}
channels.sort((a, b) => a.channel.localeCompare(b.channel));

const header = `// 由 scripts/gen-swift-protocol.mjs 从 packages/core/src/protocol/index.ts 生成。
// 不要手改 —— 改 TS 那边然后重新生成（pnpm gen:swift）。
//
// 只生成了当前 SwiftUI 外壳用到的通道；迁移到新面板时把通道名加进命令行参数。
// 这一份的意义是让 core 的类型改动在 Swift 侧变成编译错误，而不是运行时解析失败。

import Foundation

`;

const calls = channels.map((c) => {
  const args = c.params.map((p, i) => `_ a${i}: ${p}`).join(', ');
  const payload = c.params.length ? `[${c.params.map((_, i) => `a${i}`).join(', ')}]` : '[]';
  const enc = c.params.length
    ? `        var args: [JSONValue] = []\n${c.params
        .map((_, i) => `        args.append(try JSONValue(a${i}))`)
        .join('\n')}`
    : '        let args: [JSONValue] = []';
  return `    /// \`${c.channel}\`
    public func ${c.swift}(${args}) async throws -> ${c.result} {
${enc}
        return try await call("${c.channel}", args)
    }`;
}).join('\n\n');

const body = [...emitted.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, src]) => src)
  .join('\n\n');

fs.mkdirSync(path.dirname(path.resolve(root, outFile)), { recursive: true });
fs.writeFileSync(
  path.resolve(root, outFile),
  `${header}${body}\n\npublic struct NoResult: Codable, Sendable {}\n\npublic extension SidecarClient {\n${calls}\n}\n`,
  'utf8',
);

console.log(`通道 ${channels.length} 个，具名类型 ${emitted.size} 个 → ${outFile}`);
for (const c of channels) console.log(`  ${c.channel.padEnd(16)} (${c.params.join(', ')}) -> ${c.result}`);
