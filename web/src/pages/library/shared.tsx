// 面经页共用：查询、日期格式、出处的名称和打开方式。
import { useQuery } from "@tanstack/react-query";
import { Jobs, Library, type QuestionDetail, type QuestionSource } from "@/mygo";

export const briefTables = ["mianjing", "questions", "application_briefs", "interviews", "claims", "experiences"];

export function useBrief(applicationId: number | undefined) {
  return useQuery({
    queryKey: ["library", "brief", applicationId],
    queryFn: () => Library.brief(applicationId ?? 0),
    enabled: !!applicationId,
    meta: { tables: briefTables },
  });
}

export function usePersonalNotes(applicationId: number, enabled: boolean) {
  return useQuery({
    queryKey: ["library", "notes", applicationId],
    queryFn: () => Library.personalNotes(applicationId),
    enabled,
    meta: { tables: ["mianjing"] },
  });
}

const pad = (n: number) => String(n).padStart(2, "0");

export function day(ms?: number) {
  if (!ms) return "";
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dayTime(ms: number) {
  const d = new Date(ms);
  return `${day(ms)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const kindOptions = [
  { value: "project", label: "项目追问" },
  { value: "basics", label: "基础知识" },
  { value: "coding", label: "手写代码" },
  { value: "hr", label: "HR" },
] as const;

export type QuestionKind = (typeof kindOptions)[number]["value"];

export const kindLabel: Record<string, string> = Object.fromEntries(kindOptions.map((k) => [k.value, k.label]));

// 经历的种类（资料 · 经历里的叫法）
export const experienceKindLabel: Record<string, string> = {
  work: "实习",
  project: "项目",
  award: "获奖",
  education: "教育",
};

// 出处的名称：公开面经用后端生成的标题，个人面经、答疑按来源叫
export function sourceTitle(s: QuestionSource) {
  if (s.origin === "personal") return "个人面经";
  if (s.origin === "qa") return s.title ? `答疑 · ${s.title}` : "答疑";
  return s.title || s.site || "公开面经";
}

// 公开面经和答疑引用的原网页在 App 的浏览器窗口里打开；个人面经在本页打开正文
export function openSource(s: QuestionSource) {
  if (s.url) return Jobs.openSource(s.url);
  return Promise.resolve();
}

// 题目下面那行：相关经历的名称；答弱时说明来源
export function questionSub(q: QuestionDetail) {
  const exp = q.claim_details[0]?.experience_title;
  return exp ?? kindLabel[q.kind] ?? "";
}
