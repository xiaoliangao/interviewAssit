// 面试页共用：查询、日期格式、模拟记录。
import { useQuery } from "@tanstack/react-query";
import { Interviews, type ResumeSource, type ScheduleItem } from "@/mygo";

export const interviewTables = ["interviews", "applications", "jobs", "companies", "agenda_items"];
export const briefTables = ["application_briefs", "interviews", "snapshots", "claims", "claim_sources", "mianjing", "questions"];

const DAY = 24 * 60 * 60 * 1000;
const weekdays = ["日", "一", "二", "三", "四", "五", "六"];

export function pad(n: number) {
  return String(n).padStart(2, "0");
}

export function day(ms?: number | null) {
  if (!ms) return "";
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function hm(ms: number) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 「11-30 周一 14:00」
export function when(ms: number) {
  return `${day(ms)} 周${weekdays[new Date(ms).getDay()]} ${hm(ms)}`;
}

export function roundLabel(item: Pick<ScheduleItem, "kind" | "round">) {
  return item.round || (item.kind === "assessment" ? "笔试" : "面试");
}

// 简报依据的简历：投递快照、BOSS 在线简历快照或主简历
export function sourceLabel(source: ResumeSource) {
  if (source.kind === "application" && source.created_at) return `按投递时的简历（${day(source.created_at)} 版）`;
  if (source.kind === "platform") return "按 BOSS 在线简历";
  if (source.kind === "master") return "按主简历";
  return source.notice;
}

// 近期安排：一周前到两个月后的真实面试和笔试、测评（一周内结束的还能补速记）
export function useUpcoming() {
  const now = Date.now();
  const from = now - 7 * DAY - (now % (60 * 1000));
  return useQuery({
    queryKey: ["interviews", "upcoming"],
    queryFn: () => Interviews.upcoming(from, from + 67 * DAY),
    meta: { tables: interviewTables },
  });
}

export function ended(item: ScheduleItem) {
  return (item.ends_at ?? item.starts_at + 60 * 60 * 1000) < Date.now();
}

// 模拟记录。后端的列表绑定（Interviews.Mocks）接上之前为空表。
export type MockRecord = {
  id: number;
  application_id?: number;
  company?: string;
  job_title?: string;
  mode: string;
  started_at: number;
  ended_at?: number;
  questions: number;
};

export function useMocks() {
  return useQuery({
    queryKey: ["interviews", "mocks"],
    queryFn: (): Promise<MockRecord[]> => {
      const list = (Interviews as unknown as { mocks?: () => Promise<MockRecord[]> }).mocks;
      return list ? list() : Promise.resolve([]);
    },
    meta: { tables: interviewTables },
  });
}

export function minutes(m: MockRecord) {
  if (!m.ended_at) return "";
  return `${Math.max(1, Math.round((m.ended_at - m.started_at) / 60000))} 分钟`;
}
