/**
 * 职业域（DESIGN §6.3 扩展）。
 *
 * 这个工具目前所有的默认值都是给写代码的人准备的：职能族是
 * 后端/前端/算法，技能清单是 go/java/react，证据来源是 git 仓库归因。
 * 这些都**不是**求职这件事本身的一部分 —— 换成会计、设计、运营，
 * 骨架完全一样，只是这几处填的东西不同。
 *
 * 所以把「哪些东西是计算机特有的」收拢到这一层。加一个职业域
 * 应该是写一个数据文件，而不是在十几个地方加 `if (是设计师)`。
 *
 * ## 边界在哪
 *
 * 职业域**只管「填什么」，不管「怎么判」**：
 *
 *   - 它提供职能族、技能清单、题型、有哪些证据来源
 *   - 它**不能**改打分权重、硬门槛、责任等级枚举、隐私闸门
 *
 * 后面这些是这套东西的骨架。一个能改闸门的扩展点，第一个被滥用的
 * 就是闸门本身 —— 「我这个行业不需要边界声明」听起来永远很有道理。
 *
 * ## 当前只实现了 `swe`
 *
 * 接口是按「至少要能装下第二个」设计的，但只填了计算机这一个。
 * 没有第二个实现的接口是猜出来的，所以这里刻意保守：
 * 只抽了确实能从 swe 身上剥离、且别的职业一定会不同的那几项。
 */

export interface SkillGroup {
  label: string;
  /** 归一后的词。勾选写回 rubric 的就是这些字面值 */
  items: string[];
}

export interface RoleChoice {
  value: string;
  label: string;
}

/**
 * 这个职业域能拿出什么样的证据。
 *
 * 「主张要有可核验的证据」是全局规则，但**证据长什么样按职业不同**：
 * 程序员是 commit 和模块归因，设计师是作品集，销售是业绩数字，
 * 研究者是论文和引用。
 */
export interface EvidenceKinds {
  /**
   * 代码仓库归因。只有写代码的职业有 ——
   * 对别的职业，整个「接仓库 → 扫描 → 解读」的入口都不该出现在界面上。
   */
  codeRepos: boolean;
  /** 作品集 / 案例文件 */
  portfolio: boolean;
  /** 公开发表物（论文、专利、文章） */
  publications: boolean;
}

export interface QuestionKindChoice {
  value: string;
  label: string;
  /** 一句话说清这类题在练什么 */
  note: string;
}

export interface Domain {
  id: string;
  name: string;
  /** 一句话说清这个域覆盖谁 */
  note: string;
  roles: RoleChoice[];
  /** 职能族内部值 → 中文标签 */
  roleLabels: Record<string, string>;
  skillGroups: SkillGroup[];
  /** 技能这一栏在界面上叫什么。「技术栈」对设计师说不通 */
  skillLabel: string;
  evidence: EvidenceKinds;
  questionKinds: QuestionKindChoice[];
}

export const DEFAULT_DOMAIN = 'swe';
