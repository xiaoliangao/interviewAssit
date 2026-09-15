import { currentProfileVersion } from '../facts/version.js';
import { loadRubric, type LoadedRubric } from '../scoring/rubric.js';

/**
 * use-case 层（DESIGN §12.2）。
 *
 * 这一层存在的理由很具体：现在有两个壳（CLI、IPC），恢复扩展和 MCP 之后
 * 会有四个。没有这一层，「粘一份 JD 入库」这件事要写四遍，
 * 而这四遍会慢慢长歪 —— 事实上 CLI 和 IPC 已经各自抄了三处：
 * `extraTech` 的取值、guard 的平台枚举 SQL、忽略岗位时补一次分数的 SQL。
 *
 * 规矩：
 *   - 输入是纯数据，输出是能 JSON 序列化的纯数据
 *   - 不 import Electron、不 print、不读 argv
 *   - 不写只是转发一行的壳函数。 一个只把 `drillBoard(db)` 原样转发的
 *     `usecases.drillBoard(db)` 没有消除任何重复，只是多了一层要维护的名字。
 *     壳可以直接调 core —— 搬上来的标准是「这段编排在两个壳里都出现过，
 *     或者它含 SQL / 含 loadRubric() 这类壳不该知道的东西」。
 *
 * 这个文件放的是「每个壳都要先拿到的那点上下文」。
 */

export interface Versions {
  profileVersion: string;
  rubricVersion: string;
}

/** 打分的两个版本号。分数带着它们才可比 —— 换 rubric 或换简历版本后旧分数作废。 */
export function versions(): Versions {
  return { profileVersion: currentProfileVersion(), rubricVersion: loadRubric().version };
}

/** 当前 rubric。加载不了时返回 null，让调用方决定这是不是致命的。 */
export function rubricOrNull(): LoadedRubric | null {
  try {
    return loadRubric();
  } catch {
    return null;
  }
}

/**
 * 入库时用来扩展 JD 技术词表的那一份词。
 *
 * 你写过但不在通用词表里的东西（内部框架、小众库）靠它才能被 JD 解析认出来。
 * 没配 rubric 不该拦住入库 —— 两个壳里都抄着同一段 try/catch，这里收成一处。
 */
export function extraTech(): string[] {
  return rubricOrNull()?.rubric.profile.stack ?? [];
}

export interface RubricInfo {
  file: string | null;
  version: string | null;
  /** 加载失败的原因。不能吞掉 —— 它的后果是所有岗位静默地没有分数 */
  error: string | null;
}

/** 界面顶部那条「当前用的是哪份 rubric」。坏了也要能打开应用，但要说出坏在哪。 */
export function rubricInfo(): RubricInfo {
  try {
    const r = loadRubric();
    return { file: r.file, version: r.version, error: null };
  } catch (e) {
    return { file: null, version: null, error: (e as Error).message };
  }
}

/** 你要投的职能族。没配 rubric 就是「不限」。 */
export function targetRoles(): string[] {
  return rubricOrNull()?.rubric.profile.target_roles ?? [];
}

/**
 * 你现在找的是实习、校招还是社招。没配 rubric 就是 undefined。
 *
 * 返回 undefined 而不是默认成「社招」：undefined 在下游的含义是
 * 「不按档过滤」，而默认成社招会让一个还没配 rubric 的人看不到
 * 标了实习的题 —— 少了题不报错，只是空着。
 */
export function seeking(): string | undefined {
  return rubricOrNull()?.rubric.profile.seeking;
}
