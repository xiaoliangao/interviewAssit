import type { Visibility } from '@assit/contract';

/**
 * 接入点的种类。
 *
 * 没有 `cli`：曾经支持过探测本机的 `claude` / `codex` 命令行并当成一个
 * 接入点，但它是个坏抽象 —— 它跑在本机，读起来像"本地"，实际上把内容
 * 发到云端，和 `api:*` 没有区别；而它的模型、版本、计费、留存策略
 * 都在我们的视野之外，`max_visibility` 之外的任何判断都无从做起。
 * 要走云端就明确配一个 API 接入点。
 */
export type ProviderKind = 'api' | 'local';

/** 调模型的场景。路由按任务走，不是全局选一个模型（DESIGN §10.2）。 */
export type Task =
  | 'code_analysis'
  | 'code_map'
  | 'resume_rewrite'
  | 'jd_extract'
  | 'interview_chat'
  | 'question_answer'
  | 'email_classify';

export const ALL_TASKS: Task[] = [
  'code_analysis', 'code_map', 'resume_rewrite', 'jd_extract',
  'interview_chat', 'question_answer', 'email_classify',
];

/**
 * 脱敏级别。**注意这里没有 `'none'`** —— 密钥清洗不是一个级别，是地板：
 * 每一级都会跑 `scrubSecrets`，跑的内容也不由 visibility 决定。
 * 一个能关掉密钥清洗的开关，没有任何正当用途。
 *
 * - `secrets`    只跑地板。**默认**，适用于自然语言载荷（问答、主张、JD、邮件摘要）
 * - `signatures` 额外把代码删成签名骨架。**只对源码有意义** —— 对自然语言
 *                它会把整段删光，因为中文句子不匹配任何「签名 / 控制流 / 注释」形态
 * - `summary`    额外丢掉一切代码形态的行
 */
export type RedactionLevel = 'secrets' | 'signatures' | 'summary';

export interface ProviderSpec {
  id: string;
  kind: ProviderKind;
  /** 该 provider 允许处理的最高敏感级。路由层强制校验，这不是提示，是闸门。 */
  max_visibility: Visibility;
  model: string;
  endpoint?: string;
  /** keychain 里的引用名或环境变量名 —— 密钥本身永不入库 */
  credential_ref?: string;
}

export interface CompleteRequest {
  task: Task;
  visibility: Visibility;
  system?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  /** 传入后跳过缓存（测试或强制重算用） */
  noCache?: boolean;
}

export interface CompleteResult {
  text: string;
  provider: string;
  model: string;
  cacheHit: boolean;
  inputTokens?: number;
  outputTokens?: number;
}

export interface Provider {
  spec: ProviderSpec;
  isAvailable(): Promise<boolean> | boolean;
  complete(req: {
    system?: string;
    prompt: string;
    model: string;
    maxTokens: number;
    temperature?: number;
  }): Promise<{ text: string; inputTokens?: number; outputTokens?: number }>;
}

/**
 * 载荷的敏感级超过了所有可用 provider 的承受上限。
 *
 * 这是正确行为，不是故障。宁可硬失败让你去配一个本地模型，
 * 也不要静默地把公司代码发到云端 —— 后者可能直接违反雇佣合同。
 */
export class PrivacyBlocked extends Error {
  constructor(
    readonly task: Task,
    readonly visibility: Visibility,
    readonly rejected: { id: string; max: Visibility }[],
  ) {
    super(
      `任务 ${task} 的载荷是 ${visibility}，没有任何已配置的 provider 能处理它。\n` +
        rejected.map((r) => `  - ${r.id} 最高只能处理 ${r.max}`).join('\n') +
        `\n配一个本地模型（如 ollama）后重试，或把这条内容脱敏到 public 再用。`,
    );
    this.name = 'PrivacyBlocked';
  }
}

export class NoProviderAvailable extends Error {
  constructor(readonly task: Task) {
    super(`任务 ${task} 没有可用的 provider。跑 \`assit providers\` 看检测结果。`);
    this.name = 'NoProviderAvailable';
  }
}
