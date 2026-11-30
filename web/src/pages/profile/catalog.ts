// 资料的字段表（internal/profile/contract.go）：目标字段、登记字段、附件种类。随 App 发布，不会变，取一次就够。
import { useQuery } from "@tanstack/react-query";
import { Profile } from "@/mygo";

export function useCatalog() {
  return useQuery({
    queryKey: ["profile-catalog"],
    queryFn: () => Profile.catalog(),
    staleTime: Number.POSITIVE_INFINITY,
  }).data;
}

export const jobTypeLabel: Record<string, string> = {
  campus: "校招",
  intern: "实习",
  social: "社招",
};

export const attachmentKindLabel: Record<string, string> = {
  resume: "简历",
  transcript: "成绩单",
  certificate: "证书",
  portfolio: "作品集",
  evidence: "证明材料",
  other: "其他",
};

export const message = (e: unknown) =>
  e instanceof Error ? e.message : String(e);
