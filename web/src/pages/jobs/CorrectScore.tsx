// 纠正分数（JOB-21）：你给出自己认为对的两个分，点「加入评测集」，连同当时的输入和模型输出存进 evals/rank/（已脱敏）。
// 从详情的「更多 · 纠正分数…」进来（?correct=1），不改库里的分数。
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { message } from "@/pages/profile/catalog";
import { type JobDetail, Jobs } from "@/mygo";

export function CorrectScore({ job }: { job: JobDetail }) {
  const [params, setParams] = useSearchParams();
  const [resume, setResume] = useState(String(job.resume_score ?? ""));
  const [target, setTarget] = useState(String(job.target_score ?? ""));
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  if (params.get("correct") !== "1") return null;
  const close = () => setParams({}, { replace: true });
  const parse = (v: string) => {
    if (v.trim() === "") return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 100 ? n : Number.NaN;
  };
  const save = async () => {
    const r = parse(resume);
    const t = parse(target);
    if (Number.isNaN(r) || Number.isNaN(t)) {
      setError("分数为 0–100 的整数，未知留空");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const saved = await Jobs.addEval({
        job_id: job.id,
        target_id: job.target_id,
        corrected: { resume_score: r, target_score: t },
        note: note.trim(),
      });
      setDone(`已加入评测集，共 ${saved.count} 条`);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  if (done)
    return (
      <div className="mt-6 flex items-center justify-between rounded-xl bg-fill px-4 py-3">
        <span>{done}</span>
        <Button variant="text" onClick={close}>
          完成
        </Button>
      </div>
    );
  return (
    <form
      className="mt-6 flex flex-col gap-3 rounded-xl bg-fill p-4"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="grid grid-cols-[112px_1fr] items-center gap-3">
        <span className="text-t2">简历匹配</span>
        <Input
          className="num w-24"
          inputMode="numeric"
          value={resume}
          onChange={(e) => setResume(e.target.value)}
        />
        <span className="text-t2">目标匹配</span>
        <Input
          className="num w-24"
          inputMode="numeric"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        />
        <span className="text-t2">原因</span>
        <Input value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {error && <div className="text-t2">{error}</div>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="text" onClick={close}>
          取消
        </Button>
        <Button type="submit" variant="secondary" disabled={busy}>
          {busy ? "加入中" : "加入评测集"}
        </Button>
      </div>
    </form>
  );
}
