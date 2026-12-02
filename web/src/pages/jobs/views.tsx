// 岗位页顶上的「全部 / 收藏 / 校招」（12-02）：前两个是岗位库，「校招」是信息源里的校招条目（Campus.tsx）。
import { useNavigate } from "react-router";
import { Segmented } from "@/components/segmented";

export type JobsView = "all" | "starred" | "campus";

export function JobsViews({ value, onChange }: { value: JobsView; onChange?: (v: "all" | "starred") => void }) {
  const navigate = useNavigate();
  return (
    <Segmented
      className="no-drag flex-none"
      value={value}
      options={[
        { value: "all", label: "全部" },
        { value: "starred", label: "收藏" },
        { value: "campus", label: "校招" },
      ]}
      onChange={(v: JobsView) => {
        if (v === "campus") navigate("/jobs/campus");
        else if (onChange) onChange(v);
        else navigate("/jobs", { state: { view: v } });
      }}
    />
  );
}
