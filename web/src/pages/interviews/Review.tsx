// 模拟面试复盘（INT-13、14，原型 r4/review）：各段经历问到没有、答得怎样；答得欠佳的题可单独再练；
// 回答里说出的新数字进待处理确认。
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, CircleDashed } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Avatar } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Interviews, type ExperienceReview } from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { cn } from "@/lib/utils";
import { day, type MockRecord } from "./api";

const reviewTables = ["interviews", "proposals", "questions"];

function StatusIcon({ e }: { e: ExperienceReview }) {
  const cls = "size-[18px] stroke-[1.5] text-t2";
  if (e.questions === 0) return <CircleDashed className={cls} />;
  if (e.gap) return <CircleAlert className={cls} />;
  return <CircleCheck className={cls} />;
}

export function ReviewView({ id, record }: { id: number; record?: MockRecord }) {
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<number>();
  const review = useQuery({
    queryKey: ["interviews", "review", id],
    queryFn: () => Interviews.review(id),
    meta: { tables: reviewTables },
  });
  const r = review.data;
  const company = record?.company ?? "";

  const practice = async (index: number) => {
    setBusy(index);
    setError(undefined);
    try {
      const next = await Interviews.practice(id, index, { mode: "text", application_id: record?.application_id });
      const app = record?.application_id;
      navigate(`/interviews/mock/${next}${app ? `?application=${app}` : ""}`);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div>
      <div className="flex items-center gap-3">
        <Avatar>{company.slice(0, 1) || "模"}</Avatar>
        <div className="min-w-0">
          <h1 className="m-0 text-lg leading-6 font-semibold">模拟面试</h1>
          <div className="mt-1 truncate text-t2">
            {[company, record?.job_title, record ? day(record.started_at) : ""].filter(Boolean).join(" · ")}
          </div>
        </div>
      </div>

      {!r ? (
        <p className="mt-12 mb-0 text-t2">{review.isPending ? "" : review.isError ? message(review.error) : "复盘生成中"}</p>
      ) : (
        <>
          <div className="mt-12 flex flex-col gap-1">
            {r.experiences.map((e) => (
              <div
                key={e.experience_id}
                className={cn(
                  "grid h-9 grid-cols-[24px_1fr_auto_24px] items-center gap-3",
                  e.questions === 0 && "text-t2",
                )}
              >
                <StatusIcon e={e} />
                <span className={cn("truncate", e.gap && "font-medium")}>{e.experience}</span>
                <span className="text-t2">{e.status}</span>
                <span className="num text-right">{e.questions || ""}</span>
              </div>
            ))}
          </div>

          {r.questions
            .filter((q) => q.gap)
            .map((q) => (
              <section key={q.index} className="mt-12">
                <h4 className="m-0 text-sm leading-5 font-semibold">{q.question}</h4>
                <div className="mt-3">
                  <div className="mt-1 text-t2">「{q.answer}」</div>
                  <div className="mt-3">{q.gap}</div>
                  <div className="mt-3">
                    <Button variant="secondary" disabled={busy !== undefined} onClick={() => practice(q.index)}>
                      {busy === q.index ? "准备中" : "练习此题"}
                    </Button>
                  </div>
                </div>
              </section>
            ))}

          {r.facts.length > 0 && (
            <div className="mt-12 flex flex-col gap-3">
              {r.facts.map((f, i) => (
                <div key={i} className="flex items-center gap-2">
                  <span className="size-2 flex-none rounded-full bg-seal" aria-label="要你决定" />
                  <span>回答中的「{f.quote}」未出现在简历中，已记为待确认</span>
                  {r.proposal_id ? (
                    <Button variant="secondary" className="ml-auto" onClick={() => navigate(`/inbox/${r.proposal_id}`)}>
                      前往确认
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {error && <p className="mt-4 mb-0 text-seal">{error}</p>}
    </div>
  );
}
