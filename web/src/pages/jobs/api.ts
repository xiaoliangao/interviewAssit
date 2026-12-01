// 岗位页的小工具：平台和投递状态的叫法。数据形状直接用生成的绑定（Jobs.list / Jobs.get）。
import type { Job } from "@/mygo";

const platformNames: Record<string, string> = {
  boss: "BOSS",
  feishu: "飞书招聘",
  moka: "Moka",
  beisen: "北森",
  official: "官网",
  web: "网页",
  manual: "手动",
  csv: "CSV",
};
export const platformLabel = (p: string) => platformNames[p] ?? p;

const applicationStatus: Record<string, string> = {
  draft: "草稿",
  greeted: "已打招呼",
  applied: "已投递",
  assessment: "测评",
  interviewing: "面试中",
  intent: "意向",
  offer: "Offer",
  accepted: "已接受",
  declined: "已婉拒",
  rejected: "未通过",
  closed: "已结束",
};
export const applicationStatusLabel = (s: string) => applicationStatus[s] ?? s;

export const starred = (job: Job) => job.starred_at != null;
