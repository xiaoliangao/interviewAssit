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

/**
 * 调模型的场景。路由按任务走，不是全局选一个模型（DESIGN §10.2）。
 *
 * **每个任务都要有调用方**（DESIGN §12.3，`tests/discipline.test.ts` 拦）。`jd_extract`、`email_classify`
 * 曾经列在这里而 core 里没有一处调用：前者打分不调模型，后者邮件分类还是纯规则 ——
 * 它们照样印在 `assit providers` 的路由表里，像是有一步正在走模型。要用的那天连调用方一起加回来。
 */
export type Task =
  | 'code_analysis'
  | 'code_map'
  | 'resume_rewrite'
  | 'interview_chat'
  | 'question_answer'
  /** 把人审过的脱敏转写稿切成问答（interview/from-transcript.ts）。载荷是 private，不是 nda */
  | 'transcript_extract'
  /** 按知识库页面出练习题（drill/daily.ts）。每道题必须指回一页、带一句页面原文 */
  | 'kb_quiz'
  /** 每日练习做完之后的小结（drill/daily.ts）。只给人看，不改排期 */
  | 'practice_digest'
  /** 让模型从一份 Markdown 里认题（drill/import-md-llm.ts）。题和答案都必须是原文子串 */
  | 'md_extract'
  /** 采集助手每一步挑一个动作（usecases/collect-agent.ts）。动作表是固定的，模型给不出网址 */
  | 'collect_agent'
  /** 给公司名找招聘官网（usecases/find-site.ts）。载荷只有公司名和公开网页，按 public 走 */
  | 'site_finder'
  /** 网申助手（usecases/form-agent.ts）：只说「这一格填哪条资料」，值由程序照原样写。载荷有姓名、学校，按 private 走 */
  | 'form_fill'
  /** 把旧简历切成一条条经历（facts/resume-import.ts）。每条必须是原文子串，参与程度不问模型。载荷 private */
  | 'claim_extract'
  /** 按岗位写一句 BOSS 招呼语（usecases/greeting.ts）。越级用词、没出处的数字过闸门，没过用模板；发之前人确认。载荷 private */
  | 'greeting';

/**
 * 任务在界面上的说法。下面两种错误的文案会原样上屏，「kb_quiz 这一步」是一个标识符，
 * 和界面里冒出一个文件路径是同一类问题（2026-10-04 加知识库时发现，顺手把旧任务一起补上）
 */
export const TASK_LABEL: Record<Task, string> = {
  code_analysis: '代码解析',
  code_map: '代码结构图',
  resume_rewrite: '简历改写',
  interview_chat: '模拟面试',
  question_answer: '题库扩展与学习路线',
  transcript_extract: '录音提取问答',
  kb_quiz: '知识库出题',
  practice_digest: '练习小结',
  md_extract: 'AI 识别题目',
  collect_agent: '助手搜索',
  site_finder: '查找招聘官网',
  form_fill: '网申填写',
  claim_extract: '识别旧简历',
  greeting: '招呼语',
};

export const ALL_TASKS: Task[] = [
  'code_analysis', 'code_map', 'resume_rewrite',
  'interview_chat', 'question_answer', 'transcript_extract',
  'kb_quiz', 'practice_digest', 'md_extract', 'collect_agent', 'site_finder', 'form_fill',
  'claim_extract', 'greeting',
];

/**
 * 脱敏级别。注意这里没有 `'none'` —— 密钥清洗不是一个级别，是地板：
 * 每一级都会跑 `scrubSecrets`，跑的内容也不由 visibility 决定。
 * 一个能关掉密钥清洗的开关，没有任何正当用途。
 *
 * - `secrets`    只跑地板。默认，适用于自然语言载荷（问答、主张、JD、邮件摘要）
 * - `signatures` 额外把代码删成签名骨架。只对源码有意义 —— 对自然语言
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
  /** 密钥文件里的引用名 —— 密钥本身永不入库 */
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
 * 本机推理那一步该怎么做。两种错误都会用到：保密级内容的出路只有这一条，
 * 而「没装」和「装了没开」要做的事不一样 —— 前者去设置里装一个、挑个模型，
 * 后者把它打开就行。混成一句的话，开着设置页找半天也找不到要改的地方。
 *
 * 不写安装命令：这句话原样显示在界面上（「界面文案说人话」管的也是抛出来的错误）。
 */
function localRemedy(localDown: string[]): string {
  return localDown.length > 0
    ? `无法连接本地模型（${localDown.join('、')}），请打开 Ollama 或 LM Studio 后重试。`
    : '请在「设置 → 本地模型」中安装 Ollama 或 LM Studio，并选择一个模型。';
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
    /** 链上够得上这个敏感级、却连不上的本机接入点。非空 = 装过了，只是没开 */
    readonly localDown: string[] = [],
  ) {
    // 这句话会原样显示在界面上，而且它是**唯一**告诉人「下一步做什么」的地方。
    // 两种情况的出路完全不同，混成一句的后果是按着错的那条去弄：
    //   private  → 你自己的东西，给某个接入点打开开关就行
    //   nda      → 你对别人的承诺，云端接入点永远不行，没有开关
    const label: Record<string, string> = { public: '公开', private: '私有', nda: '保密' };
    const out =
      visibility === 'nda'
        ? '保密内容只能由本地模型处理，不能发送到云端。\n' +
          `${localRemedy(localDown)}也可以修改该内容的可见范围。`
        : localDown.length > 0
          ? localRemedy(localDown) + '也可以在设置中为模型服务开启「允许处理私有内容」。'
          : '请在设置中为模型服务开启「允许处理私有内容」，或使用本地模型。';
    super(
      `「${TASK_LABEL[task] ?? task}」涉及${label[visibility] ?? visibility}内容，当前的模型服务均不能处理：\n` +
        rejected.map((r) => `  - ${r.id}：仅可处理${label[r.max] ?? r.max}内容`).join('\n') +
        `\n${out}`,
    );
    this.name = 'PrivacyBlocked';
  }
}

/**
 * 压根没有能走的接入点。
 *
 * 和 PrivacyBlocked 分开：那个是「有，但都扛不住这个敏感级」，这个是「一个能用的都没有」。
 * 但出路要看敏感级 —— 保密级的内容去配一个云端 key 也没用，那条路永远不通，
 * 这时候只能指向本机推理；可公开 / 私有的内容才是「去配一个接入点」。
 */
export class NoProviderAvailable extends Error {
  constructor(
    readonly task: Task,
    readonly visibility: Visibility = 'public',
    /** 链上配过、但连不上的本机接入点 */
    readonly localDown: string[] = [],
  ) {
    // 这句话会原样显示在界面上（模拟面试追不下去时就是它），所以不能写命令行调用 ——
    // 「界面文案说人话」那条规矩管的不只是静态文案，也管抛出来的错误
    super(
      visibility === 'nda'
        ? `「${TASK_LABEL[task] ?? task}」涉及保密内容，只能由本地模型处理。${localRemedy(localDown)}`
        : localDown.length > 0
          ? `「${TASK_LABEL[task] ?? task}」没有可用的模型服务。${localRemedy(localDown)}也可以在设置中添加模型服务。`
          : `「${TASK_LABEL[task] ?? task}」没有可用的模型服务。请在设置中添加模型服务，或选择本地模型。`,
    );
    this.name = 'NoProviderAvailable';
  }
}
