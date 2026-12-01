// 岗位详情里的两个分（JOB-13～17、22）：简历匹配列出引用的要点和编号，目标匹配列出各维度的理由；
// 未知项写明是哪几项、最多能把分数改多少。被硬门槛排除的只写原因。
import type { Dimension, JobDetail } from "@/mygo";

export function Scores({ job }: { job: JobDetail }) {
  const d = job.score_detail;
  if (!d)
    return job.resume_score == null && job.target_score == null ? (
      <div className="mt-12 text-t2">尚未打分</div>
    ) : null;
  if (d.excluded?.length)
    return (
      <section className="mt-12 flex flex-col gap-3">
        {d.excluded.map((g) => (
          <div key={g.key}>{g.reason}</div>
        ))}
      </section>
    );
  const label = (key: string) => job.labels[key] ?? key;
  const claimTitle = (code: string) => job.claim_titles[code] ?? "";

  // 简历匹配：引用的要点（去重，按第一次出现）；没有引用时退回维度名
  const cited: string[] = [];
  for (const dim of d.resume)
    if (dim.score != null)
      for (const c of dim.claims ?? []) if (!cited.includes(c)) cited.push(c);
  const resumeItems =
    cited.length > 0
      ? cited.map((c) => ({ left: claimTitle(c) || c, right: c }))
      : d.resume
          .filter((x) => x.score != null)
          .map((x) => ({ left: x.reason || label(x.key), right: "" }));
  const targetItems = d.target
    .filter((x) => x.score != null)
    .map((x) => ({ left: x.reason || label(x.key), right: "" }));

  return (
    <>
      <div className="mt-12 grid grid-cols-2 gap-12 max-[720px]:grid-cols-1">
        <Column
          swatch="bg-t1"
          value={job.resume_score}
          label="简历匹配"
          items={resumeItems}
          unknown={unknownLine(d.resume, d.resume_swing, label, d.summary)}
        />
        <Column
          swatch="bg-[var(--ring-b)]"
          value={job.target_score}
          label="目标匹配"
          items={targetItems}
          unknown={unknownLine(d.target, d.target_swing, label, false)}
        />
      </div>
      {d.warnings?.length ? (
        <div className="mt-6 flex flex-col gap-1 text-t2">
          {d.warnings.map((g) => (
            <div key={g.key}>{g.reason}</div>
          ))}
        </div>
      ) : null}
    </>
  );
}

function unknownLine(
  dims: Dimension[],
  swing: number,
  label: (key: string) => string,
  summary: boolean,
) {
  if (summary) return "只有摘要，详情未读全";
  const unknown = dims.filter((x) => x.score == null).map((x) => label(x.key));
  if (unknown.length === 0) return "";
  return `${unknown.join("、")}未知${swing > 0 ? `，误差最多 ±${swing}` : ""}`;
}

function Column({
  swatch,
  value,
  label,
  items,
  unknown,
}: {
  swatch: string;
  value: number | null | undefined;
  label: string;
  items: { left: string; right: string }[];
  unknown: string;
}) {
  return (
    <div>
      <div className="flex items-baseline gap-2">
        <span className={`size-2 self-center rounded-full ${swatch}`} />
        <span className="num text-[28px] leading-8 font-semibold tracking-[-0.02em]">
          {value ?? "—"}
        </span>
        <span className="text-t2">{label}</span>
      </div>
      <ul className="m-0 mt-4 flex list-none flex-col gap-3 p-0 pl-5">
        {items.map((it) => (
          <li key={it.left + it.right} className="flex justify-between gap-3">
            <span className="min-w-0">{it.left}</span>
            {it.right && (
              <span className="num text-xs leading-5 text-t2">{it.right}</span>
            )}
          </li>
        ))}
        {unknown && <li className="text-t2">{unknown}</li>}
      </ul>
    </div>
  );
}
