import { SeekingKind } from '@assit/contract';

/**
 * 手动录入岗位的模板（2026-10-04 用户要求「需要一个手动录入的模版，链接、JD、名称、薪资这样的」）。
 *
 * 一份纯文本模板，人在哪儿都能填（备忘录、聊天记录里攒着的岗位），贴回来就认；几条之间用一行 `---` 隔开，
 * 一次能录好几条。界面上的表单和这份模板是同一组字段 —— 字段只在这里定义一次。
 *
 * 只认写明的字段，不从正文里猜公司、职位：猜错了身份键就错，同一个岗位会在池子里出现两次
 */

export interface ManualJob {
  title: string;
  company: string;
  city?: string;
  /** 原样记，打分时再解析（「20-30K·14薪」「200元/天」） */
  salary?: string;
  hire?: SeekingKind;
  url?: string;
  jd: string;
}

export const MANUAL_TEMPLATE = `职位：
公司：
城市：
薪资：
招聘类型：实习 / 校招 / 社招（留一个）
链接：
JD：
（把职位描述整段贴在这一行下面，可以多行；JD 放在最后）
`;

/** 填好的样子，界面上给人照着填 */
export const MANUAL_EXAMPLE = `职位：后端开发实习生
公司：某某科技
城市：杭州
薪资：200-300元/天
招聘类型：实习
链接：https://example.com/jobs/123
JD：
岗位职责：
1. 负责 Agent 平台后端服务开发
任职要求：
1. 熟悉 Go 或 Python，了解 MySQL
---
职位：数据开发工程师
公司：另一家公司
薪资：20-30K·14薪
招聘类型：社招
JD：
负责离线数仓建设与数据管道维护，熟悉 SQL 与 Spark。
`;

const LABELS: [keyof ManualJob, RegExp][] = [
  ['title', /^(职位名称|职位|岗位名称|岗位|名称)$/],
  ['company', /^(公司名称|公司)$/],
  ['city', /^(城市|工作地点|地点)$/],
  ['salary', /^(薪资|薪酬|工资|待遇)$/],
  ['hire', /^(招聘类型|类型)$/],
  ['url', /^(链接|网址|url|URL|地址)$/],
  ['jd', /^(JD|jd|职位描述|岗位描述|岗位职责及要求)$/],
];

/** 模板里没删掉的提示语，当没填 */
const PLACEHOLDER = /^（.*）$|^实习\s*\/\s*校招\s*\/\s*社招/;

/** 一条的毛病；没有就是 null */
export function checkManualJob(j: Partial<ManualJob>): string | null {
  if (!j.title?.trim()) return '缺职位名称';
  if (!j.company?.trim()) return '缺公司 —— 同一家公司的同一个职位靠它认重，不填会在池子里重复';
  if ((j.jd ?? '').replace(/\s+/g, '').length < 20) return 'JD 太短（至少 20 个字）—— 打分全靠它';
  if (j.url && !/^https?:\/\/\S+$/i.test(j.url.trim())) return '链接要以 http:// 或 https:// 开头';
  return null;
}

export function parseManualJobs(text: string): { jobs: ManualJob[]; problems: string[] } {
  const jobs: ManualJob[] = [];
  const problems: string[] = [];
  const blocks = text.replace(/\r\n?/g, '\n').split(/^\s*-{3,}\s*$/m).map((b) => b.trim()).filter(Boolean);
  blocks.forEach((block, i) => {
    const j: Partial<Record<keyof ManualJob, string>> = {};
    const lines = block.split('\n');
    let inJd = false;
    const jd: string[] = [];
    // JD 放在最后：「JD：」之后到 --- 之前全是正文。正文里常有「岗位职责：」「工作地点：」这种行，
    // 要是见一个字段名就收尾，JD 会被腰斩、后半截还被当成城市
    for (const line of lines) {
      if (inJd) {
        if (!PLACEHOLDER.test(line.trim())) jd.push(line);
        continue;
      }
      const m = line.match(/^\s*([^:：\n]{1,8})\s*[:：]\s*(.*)$/);
      const key = m ? LABELS.find(([, re]) => re.test(m[1]!.trim()))?.[0] : undefined;
      if (!m || !key) continue;
      const v = m[2]!.trim();
      if (key === 'jd') {
        inJd = true;
        if (v && !PLACEHOLDER.test(v)) jd.push(v);
      } else if (v && !PLACEHOLDER.test(v)) {
        j[key] = v;
      }
    }
    const hireRaw = j.hire?.trim();
    const hire = hireRaw ? SeekingKind.safeParse(hireRaw.replace(/^(实习生|日常实习|暑期实习)$/, '实习')) : null;
    const job: ManualJob = {
      title: (j.title ?? '').trim(),
      company: (j.company ?? '').trim(),
      ...(j.city?.trim() ? { city: j.city.trim() } : {}),
      ...(j.salary?.trim() ? { salary: j.salary.trim() } : {}),
      ...(hire?.success ? { hire: hire.data } : {}),
      ...(j.url?.trim() ? { url: j.url.trim() } : {}),
      jd: jd.join('\n').trim(),
    };
    const label = job.title || `第 ${i + 1} 条`;
    if (hireRaw && !hire?.success) problems.push(`${label}：招聘类型只认 实习 / 校招 / 社招，「${hireRaw}」没记`);
    const bad = checkManualJob(job);
    if (bad) { problems.push(`${label}：${bad}`); return; }
    jobs.push(job);
  });
  if (blocks.length === 0) problems.push('没有内容');
  return { jobs, problems };
}
