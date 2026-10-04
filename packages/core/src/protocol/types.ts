import type {
  FieldRequest, Finding, LocalInferenceView, ProfileDraft, ReadingRef, RubricDraft, TrackExercise,
} from '../index.js';

/**
 * 只存在于调用面上的数据形状 —— 领域层没有对应概念，是外壳发问时才拼出来的视图。
 *
 * 它们原先手写在 preload 里。搬到这里的理由不是整理癖：preload 跑在渲染侧，
 * 而这些形状将来要由 sidecar 产出给 SwiftUI。留在 preload 就意味着第二个外壳
 * 只能再抄一遍，而抄本会漂移 —— core 里那 19 个已漂移的镜像类型就是先例。
 */

export interface AppContext {
  dataDir: string;
  dbPath: string;
  rubricFile: string | null;
  rubricVersion: string | null;
  rubricError: string | null;
  profileVersion: string;
  factsOk: boolean;
  factsErrors: number;
  claimCount: number;
  sourceCount: number;
}

export interface Facets {
  roleFamilies: string[];
  platforms: string[];
  cities: string[];
}

export interface AppSnapshot {
  hasResume: boolean;
  resumeBytes: number;
  jd: string | null;
  greeting: string | null;
  forms: { domain: string; url: string | null; data: unknown }[];
}

export interface DomainView {
  id: string;
  name: string;
  note: string;
  roles: { value: string; label: string }[];
  roleLabels: Record<string, string>;
  skillGroups: { label: string; items: string[] }[];
  /** 技能那一栏在界面上叫什么。「技术栈」对设计师说不通 */
  skillLabel: string;
  /** 这个域能拿出什么样的证据。codeRepos=false 时整个仓库入口不出现 */
  evidence: { codeRepos: boolean; portfolio: boolean; publications: boolean };
  questionKinds: { value: string; label: string; note: string }[];
}

export interface FactsView {
  profile: ProfileDraft;
  profileFile: string;
  fieldRequests: FieldRequest[];
  rubric: RubricDraft;
  rubricFile: string | null;
  findings: Finding[];
  /** 当前职业域。职能、技能清单、有哪些证据来源都从它来 */
  domain: DomainView;
  /** 已实现的职业域。当前只有计算机一个 */
  domains: { id: string; name: string; note: string }[];
  /** 可勾选的技能清单。和 JD 解析用的是同一份词表 */
  stackCatalog: { label: string; items: string[] }[];
  /** 职能：显示中文，存英文 */
  roleChoices: { value: string; label: string }[];
  provinces: { name: string; cities: string[] }[];
}

export interface GuardRow {
  platform: string;
  locked: boolean;
  lockKind: string | null;
  lockReason: string | null;
  usedToday: number;
  dailyLimit: number;
  /** 还在首轮闸门里：这个平台只跑过 1 页、只收了 1 条 */
  firstRunPending: boolean;
  firstRunAttempts: number;
  firstRunClearedAt: string | null;
}

export interface LatexProbe {
  engine: { cmd: string; kind: string; version: string } | null;
  reason: string | null;
  /** 照着做就能装上的命令 */
  install: string[];
}

export interface ProviderView {
  id: string;
  label: string;
  protocol: 'openai' | 'anthropic';
  baseUrl: string;
  model: string;
  enabled: boolean;
  /** 路由表里的 id（api:xxx / local:xxx）。由地址**和**声明的引擎身份共同决定 */
  routeId?: string;
  kind?: 'api' | 'local';
  maxVisibility?: 'public' | 'private' | 'nda';
  /**
   * 跑在这个回环地址上的本机推理服务 —— 用户声明的，系统证实不了。
   * 没有它，回环地址也只按 public 对待（`127.0.0.1:8080` 上可能是云中转）。
   */
  localEngine?: 'ollama' | 'lmstudio' | 'vllm' | 'llamacpp' | 'other' | null;
  /** 地址是回环的。和 `kind` 分开给 —— 界面要能说出「地址够了但身份没填」 */
  loopback?: boolean;
  /**
   * 你允许这个云端接入点处理**私有**内容。抬到 `private`，抬不到 `nda` ——
   * private 是你自己的东西，nda 是你对别人的承诺。
   */
  acceptsPrivate?: boolean;
  /**
   * 你允许把**面试录音**发给这个接入点转写（只对 openai 协议有意义）。
   * 和 acceptsPrivate 是两个决定：录音里有对方的声音。勾了之后每次转写还要再确认
   */
  acceptsRecordings?: boolean;
  /** 转写用的模型名。空 = 这个接入点不做转写 */
  audioModel?: string | null;
  hasKey?: boolean;
  /** 尾四位。完整 key 永远不回渲染进程 */
  keyHint?: string | null;
  /** 哪些任务会首选它。空 = 配了但没人用 */
  usedFor?: string[];
}

export interface SettingsView {
  providers: ProviderView[];
  /**
   * 本机推理：这台机器上开着哪家、各有哪些模型、你选了哪个。
   * 以前这里是 `builtins` —— 一个写死模型名的内置接入点，没装时也照样列着
   */
  local: LocalInferenceView;
  configError: string | null;
  keychain: 'macos-security' | 'libsecret' | 'none';
  /** 只用来给「在访达中显示」这个按钮用，不往界面上印 */
  dbPath: string;
}

export interface RepoSession {
  fullName: string;
  explained: string[];
  scannedAt: string;
}


export interface TrackStageView {
  stageId: string;
  title: string;
  topic: string;
  points: number;
  pointList: string[];
  reading: ReadingRef[];
  exercises: number;
  exerciseList: TrackExercise[];
  inLibrary: number;
  coding: number;
  due: number;
  weak: number;
  addedExercises: string[];
}
