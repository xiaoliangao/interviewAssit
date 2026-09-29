import fs from 'node:fs';
import path from 'node:path';
import type { Profile } from '@assit/contract';
import { buildDoc, renderTemplateHtml, BUILTIN_TEMPLATES } from '@assit/core';

const OUT = process.argv[2]!;

// 六段经历 × 每段 6 条 bullet，足够压到三页 —— 单页排不出分页问题
const COMPANIES = [
  ['某某科技', '后端工程师', '交易', '2020-07', '2023-08'],
  ['某某实习公司', '后端实习生', '', '2019-06', '2019-09'],
  ['云图数据', '资深后端工程师', '基础架构', '2023-09', ''],
  ['明泉网络', '服务端开发', '支付', '2018-03', '2019-05'],
] as const;

function profile(): Profile {
  return {
    version: 'v1',
    fields: {
      'name.zh': '张三', phone: '13800000000', email: 'a@b.com',
      city: '杭州', github: 'https://github.com/x',
    },
    records: {
      education: [
        { school: '某某大学', degree: '本科', major: '计算机科学与技术',
          start_at: '2016-09', end_at: '2020-06', is_statutory: true },
        { school: '某某理工大学', degree: '硕士', major: '软件工程',
          start_at: '2020-09', end_at: '2023-06', is_statutory: true },
      ],
      employment: COMPANIES.map(([company, title, department, start_at, end_at]) => ({
        company, title, department, city: '杭州',
        start_at, end_at: end_at || null, is_current: !end_at, kind: '工作',
      })),
      certificate: [], language: [],
    },
    preferences: {},
  } as unknown as Profile;
}

const LINES = [
  '重构库存扣减链路，把 P99 从 800ms 降到 120ms，期间没有出现超卖',
  '缓存命中率提升 50%，涉及 user_id 与 order&item 两张表的联合索引重建',
  '把对账任务从单机定时脚本迁到分片调度，日终对账窗口由 40 分钟压到 6 分钟',
  '设计并落地灰度发布的流量染色方案，上线事故回滚时间从小时级降到分钟级',
  '牵头治理慢查询，梳理出 37 条缺索引语句并逐条验证执行计划',
  '把订单状态机从散落在服务层的 if 分支收敛成显式状态表，新增状态的改动点从 9 处降到 1 处',
];

const bullets = COMPANIES.flatMap(([company]) =>
  LINES.map((text, i) => ({ section: company, text, claimId: `${company}-${i}` })),
);
// 待补占位符必须活着穿过排版 —— 它是「这份还不能发出去」的唯一信号
bullets.push({
  section: '开源项目',
  text: '实现了一个 C# 解析器，【请写清楚哪部分是你做的】，覆盖率【待补】',
  claimId: 'oss-1',
});

const doc = buildDoc({ profile: profile(), bullets: bullets as never, targetRole: '后端开发' });

fs.mkdirSync(OUT, { recursive: true });
const htmlTemplates = BUILTIN_TEMPLATES.filter((t) => t.engine === 'html');
for (const t of htmlTemplates) {
  const html = renderTemplateHtml(doc, t.id);
  const f = path.join(OUT, `${t.id}.html`);
  fs.writeFileSync(f, html, 'utf8');
  console.log(`${t.id.padEnd(16)} ${html.length} 字节  ${f}`);
}
