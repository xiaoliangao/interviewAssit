import { TECH_CATALOG } from '../jobs/tech-catalog.js';
import type { Domain } from './types.js';

/**
 * 计算机 / 软件。**目前唯一实现完整的职业域。**
 *
 * 这个文件里的东西原本散在四个地方（`jobs/ingest.ts` 的职能表、
 * `jobs/tech-catalog.ts` 的技术清单、`drill/syllabus.ts` 的题型、
 * 界面里写死的「代码仓库」入口）。收拢到一处的目的不是整洁，
 * 是让「加一个职业域」这件事有一个明确的落点 ——
 * 散着的时候，加一个会计域意味着去十几个地方各加一个分支，
 * 而漏掉的那一处不会报错，只会让会计看到一个「后端开发」的选项。
 *
 * 技能清单直接复用 `TECH_CATALOG`，不另抄一份：它和 JD 解析的词表
 * （`TECH_LEXICON`）是绑死的，抄一份出来就会漂移，而漂移的后果是
 * 你明明勾了某个技术，分数里却算没命中，且不报错。
 */
export const SWE: Domain = {
  id: 'swe',
  name: '计算机 / 软件',
  note: '研发、算法、数据、运维、测试、安全，以及技术侧的产品与管理。',

  roleLabels: {
    backend: '后端开发',
    frontend: '前端 / 客户端',
    fullstack: '全栈开发',
    sre: '运维 / SRE',
    algo: '算法',
    data: '数据开发',
    qa: '测试',
    security: '安全',
    architect: '架构师',
    pm: '产品经理',
    design: '设计',
    em: '技术管理',
    swe: '研发（未细分）',
    other: '非技术 / 其他',
  },

  // 顺序按国内技术岗的常见程度排，不是字母序 ——
  // 下拉框里第一屏能不能看到自己那一行，决定了要不要滚动
  roles: [
    'backend', 'frontend', 'fullstack', 'algo', 'data', 'sre', 'qa',
    'security', 'architect', 'swe', 'em', 'pm', 'design', 'other',
  ].map((value) => ({ value, label: '' })),

  skillLabel: '技术栈',
  skillGroups: TECH_CATALOG,

  evidence: {
    // 只有这个域是 true。别的职业没有 git 归因这回事，
    // 整个「接仓库 → 扫描 → 解读」的入口都不该出现在他们的界面上
    codeRepos: true,
    portfolio: false,
    publications: false,
  },

  questionKinds: [
    { value: 'concept', label: '概念题', note: '八股与原理。答得出但讲不清的，就是还没真懂' },
    { value: 'algorithm', label: '算法题', note: '数据结构与算法。笔试和一面的主要形态' },
    { value: 'coding', label: '编码题', note: '写一段能跑的代码，或者读一段代码说问题' },
  ],
};

// label 从 roleLabels 补齐，避免两处各写一遍职能中文名
for (const r of SWE.roles) r.label = SWE.roleLabels[r.value] ?? r.value;
