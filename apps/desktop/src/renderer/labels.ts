/**
 * 界面上的中文标签。
 *
 * **不从 preload 里 import 值** —— preload 跑在 Node 侧（它 import 了 electron），
 * 渲染层把它当值引进来会在 bundle 里拖进 `__dirname`，整页白屏。
 * 只能 `import type`。所以这份映射在渲染层单独放一份。
 */

export const ROLE_LABEL: Record<string, string> = {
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
};

export function roleLabel(family: string | null | undefined): string {
  if (!family) return '未判定';
  return ROLE_LABEL[family] ?? family;
}
