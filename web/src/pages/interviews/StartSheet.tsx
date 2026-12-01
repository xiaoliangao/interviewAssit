// 开始模拟面试（INT-06、19）：选一份投递（不选就按主简历和当前方向）、文字或语音。
// 文字在这里准备好就进面试；语音的报价和开场在面试页里做。
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Segmented } from "@/components/segmented";
import { Sheet } from "@/components/sheet";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Applications, Interviews } from "@/mygo";
import { message } from "@/pages/profile/catalog";

const NONE = "master";
type Mode = "text" | "voice";

export function StartSheet({
  open,
  onOpenChange,
  applicationId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId?: number;
}) {
  const navigate = useNavigate();
  const apps = useQuery({
    queryKey: ["applications"],
    queryFn: () => Applications.list(),
    enabled: open,
    meta: { tables: ["applications", "jobs", "companies"] },
  });
  const [picked, setPicked] = useState<string>();
  const [mode, setMode] = useState<Mode>("text");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const value = picked ?? (applicationId ? String(applicationId) : NONE);
  const appID = value === NONE ? undefined : Number(value);

  const start = async () => {
    setError(undefined);
    if (mode === "voice") {
      onOpenChange(false);
      navigate(`/interviews/mock/new?mode=voice${appID ? `&application=${appID}` : ""}`);
      return;
    }
    setBusy(true);
    try {
      const id = await Interviews.prepare({ mode: "text", application_id: appID });
      onOpenChange(false);
      navigate(`/interviews/mock/${id}${appID ? `?application=${appID}` : ""}`);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  // 已投出去的才有简历快照；草稿按主简历
  const rows = (apps.data ?? []).filter((a) => a.status !== "draft");

  return (
    <Sheet
      open={open}
      onOpenChange={(v) => {
        if (!busy) onOpenChange(v);
        if (!v) setError(undefined);
      }}
      title="开始模拟面试"
      actions={
        <>
          <Button variant="text" disabled={busy} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" disabled={busy} onClick={start}>
            {busy ? "准备中" : "开始"}
          </Button>
        </>
      }
    >
      <div className="mt-6 grid grid-cols-[56px_1fr] items-center gap-x-3 gap-y-4">
        <span className="text-t2">投递</span>
        <Select value={value} onValueChange={setPicked} disabled={busy}>
          <SelectTrigger className="w-full" aria-label="投递">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>主简历</SelectItem>
            {rows.map((a) => (
              <SelectItem key={a.id} value={String(a.id)}>
                {a.company} · {a.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-t2">方式</span>
        <span>
          <Segmented
            value={mode}
            options={[
              { value: "text", label: "文字" },
              { value: "voice", label: "语音" },
            ]}
            onChange={setMode}
          />
        </span>
      </div>
      {error && <p className="mt-4 mb-0 text-seal">{error}</p>}
    </Sheet>
  );
}
