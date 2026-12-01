// 备面简报（INT-01～05，原型 r8/interview-brief、r10/brief-consistency）：
// 和上次投这家的简历对比、最可能深挖、数字要讲得清、高频问题、此前各轮；真实面试结束后补速记。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  CircleAlert,
  CircleCheck,
  Clock,
  Code,
  FileText,
  GitCompare,
  type LucideIcon,
  MessageCircleQuestion,
  Plus,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useNavigate } from "react-router";
import { useBackground } from "@/app/background";
import { Avatar } from "@/components/layout";
import { Section } from "@/components/section";
import { Button } from "@/components/ui/button";
import {
  Applications,
  type Difference,
  Interviews,
  Library,
  Profile,
  type Recap,
  type RuneRange,
  type ScheduleItem,
} from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { briefTables, day, ended, interviewTables, roundLabel, sourceLabel, when } from "./api";
import { RecapSheet } from "./RecapSheet";

const diffKinds: Record<string, { label: string; icon: LucideIcon }> = {
  number: { label: "数字不同", icon: CircleAlert },
  role: { label: "角色不同", icon: GitCompare },
  time: { label: "时间不同", icon: Clock },
  added: { label: "本次新增", icon: Plus },
};

function Dot() {
  return <span className="size-2 flex-none rounded-full bg-seal" aria-label="要你决定" />;
}

// 列表里一行：图标、正文、右边等宽编号或按钮（原型 .bi）
function Line({ icon: Icon, children, aside }: { icon: LucideIcon; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="grid min-h-9 grid-cols-[24px_1fr_auto] items-center gap-3">
      <Icon className="size-[18px] stroke-[1.5] text-t2" />
      <span className="min-w-0">{children}</span>
      <span className="flex items-center gap-2 text-t2">{aside}</span>
    </div>
  );
}

// 按 rune 下标给改动的字加底
function Marked({ text, ranges }: { text: string; ranges: RuneRange[] }) {
  const chars = Array.from(text);
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [i, r] of [...ranges].sort((a, b) => a.start - b.start).entries()) {
    if (r.start < at) continue;
    parts.push(chars.slice(at, r.start).join(""));
    parts.push(
      <mark key={i} className="bg-transparent font-semibold text-inherit shadow-[inset_0_-6px_0_var(--sel)]">
        {chars.slice(r.start, r.end).join("")}
      </mark>,
    );
    at = r.end;
  }
  parts.push(chars.slice(at).join(""));
  return <>{parts}</>;
}

// 资料页按要点编号定位：编号换成要点的行号
function useClaimIds() {
  const list = useQuery({
    queryKey: ["experiences"],
    queryFn: () => Profile.experiences(),
    meta: { tables: ["experiences", "claims", "claim_sources"] },
  });
  const ids = new Map<string, number>();
  for (const e of list.data ?? []) for (const c of e.claims) ids.set(c.code, c.id);
  return ids;
}

export function BriefView({ applicationId, item }: { applicationId: number; item?: ScheduleItem }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const claims = useClaimIds();
  const background = useBackground();
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState<string>();
  const [recapOpen, setRecapOpen] = useState(false);

  const brief = useQuery({
    queryKey: ["interviews", "brief", applicationId],
    queryFn: () => Interviews.brief(applicationId),
    meta: { tables: briefTables },
  });
  const diffs = useQuery({
    queryKey: ["interviews", "consistency", applicationId],
    queryFn: () => Interviews.consistency(applicationId),
    meta: { tables: ["snapshots", "applications", "claims"] },
  });
  const library = useQuery({
    queryKey: ["library", "brief", applicationId],
    queryFn: () => Library.brief(applicationId),
    meta: { tables: ["mianjing", "questions", "application_briefs"] },
  });
  const real = item && item.kind === "real" && ended(item);
  const recap = useQuery({
    queryKey: ["interviews", "recap", item?.id],
    queryFn: () => Interviews.recap(item!.id),
    enabled: !!real,
    meta: { tables: interviewTables },
  });

  const company = item?.company ?? library.data?.company ?? "";
  const role = item?.job_title ?? library.data?.role ?? "";
  const b = brief.data;
  const generating =
    requested || (background?.running ?? []).some((t) => t.kind === "interview.brief");

  const generate = async () => {
    setError(undefined);
    try {
      await Interviews.enqueueBrief(applicationId, item?.id ?? null);
      setRequested(true);
    } catch (e) {
      setError(message(e));
    }
  };

  const openClaim = (code?: string) => {
    const id = code ? claims.get(code) : undefined;
    navigate(id ? `/profile/experience/${id}` : "/profile/experience");
  };

  const openSnapshot = async (applicationID?: number, snapshotID?: number) => {
    if (!applicationID || !snapshotID) return;
    setError(undefined);
    try {
      await Applications.openSnapshot(applicationID, snapshotID, "resume");
    } catch (e) {
      setError(message(e));
    }
  };

  const meta = [item ? when(item.starts_at) : "", b ? sourceLabel(b.source) : ""].filter(Boolean).join(" · ");
  const questions = [...(b?.questions ?? [])].sort((x, y) => y.mentions - x.mentions).slice(0, 5);
  const first = diffs.data?.[0];

  return (
    <div>
      <div className="flex items-center gap-3">
        <Avatar>{company.slice(0, 1)}</Avatar>
        <div className="min-w-0">
          <h1 className="m-0 truncate text-lg leading-6 font-semibold">
            {[item ? roundLabel(item) : "备面简报", [company, role].filter(Boolean).join(" ")].filter(Boolean).join(" · ")}
          </h1>
          {meta && <div className="mt-1 truncate text-t2">{meta}</div>}
        </div>
      </div>

      {real && recap.isSuccess && (
        <Section
          title="面试速记"
          aside={
            !recap.data || recap.data.skipped ? (
              <Button variant="secondary" onClick={() => setRecapOpen(true)}>
                填写速记
              </Button>
            ) : undefined
          }
        >
          {recap.data && !recap.data.skipped && <RecapLines recap={recap.data} />}
        </Section>
      )}

      {(diffs.data?.length ?? 0) > 0 && first && (
        <Section
          title="和上次投这家的简历对比"
          aside={`上次：${[first.previous_target, first.previous_source.created_at ? `${day(first.previous_source.created_at)} 版` : ""].filter(Boolean).join(" · ")}`}
        >
          <div className="mt-3 flex flex-col gap-2">
            {diffs.data!.map((d, i) => (
              <DiffCard key={i} d={d} onOpen={openSnapshot} onExplain={() => openClaim(d.claim_code)} />
            ))}
          </div>
        </Section>
      )}

      {!b ? (
        <div className="mt-8 flex items-center gap-3">
          {generating ? (
            <span className="text-t2">简报生成中</span>
          ) : brief.isPending ? null : (
            <>
              <span className="text-t2">尚未生成简报</span>
              <Button variant="secondary" onClick={generate}>
                生成简报
              </Button>
            </>
          )}
        </div>
      ) : (
        <>
          {b.deep_dives.length > 0 && (
            <Section title="最可能深挖">
              <div className="mt-2 flex flex-col">
                {b.deep_dives.map((d, i) => (
                  <Line
                    key={i}
                    icon={d.metric_unbacked ? CircleAlert : FileText}
                    aside={<span className="num">{d.claim_code}</span>}
                  >
                    {[d.question, d.why].filter(Boolean).join(" · ")}
                  </Line>
                ))}
              </div>
            </Section>
          )}

          {b.numbers.length > 0 && (
            <Section title="数字要讲得清">
              <div className="mt-2 flex flex-col">
                {b.numbers.map((n, i) => (
                  <Line
                    key={i}
                    icon={n.backed ? CircleCheck : CircleAlert}
                    aside={
                      n.backed ? undefined : (
                        <>
                          <Dot />
                          <Button variant="secondary" onClick={() => openClaim(n.claim_code)}>
                            补充出处
                          </Button>
                        </>
                      )
                    }
                  >
                    「{n.text}」：
                    {n.backed
                      ? `出处为${n.sources[0] ? ` ${n.sources[0].name}` : "已登记"}`
                      : `${n.number} 缺少出处`}
                  </Line>
                ))}
              </div>
            </Section>
          )}

          {questions.length > 0 && (
            <Section title="高频问题">
              <div className="mt-2 flex flex-col">
                {questions.map((q) => (
                  <Line
                    key={q.id}
                    icon={q.kind === "coding" ? Code : MessageCircleQuestion}
                    aside={<span className="num">{q.mentions}</span>}
                  >
                    {q.text}
                  </Line>
                ))}
              </div>
            </Section>
          )}

          {b.prior_rounds.some((r) => r.recap && !r.recap.skipped) && (
            <Section title="此前各轮">
              {b.prior_rounds.map((r) =>
                r.recap && !r.recap.skipped ? (
                  <div key={r.interview_id} className="mt-3">
                    <div className="font-medium">{r.round || (r.kind === "mock" ? "模拟面试" : "面试")}</div>
                    <RecapLines recap={r.recap} />
                  </div>
                ) : null,
              )}
            </Section>
          )}
        </>
      )}

      {error && <p className="mt-4 mb-0 text-seal">{error}</p>}

      {item && (
        <RecapSheet
          open={recapOpen}
          meta={[company, roundLabel(item), `${when(item.starts_at)}`].filter(Boolean).join(" · ")}
          onSave={async (v) => {
            await Interviews.saveRecap(item.id, { ...v });
            setRecapOpen(false);
            await client.invalidateQueries({ queryKey: ["interviews", "recap", item.id] });
          }}
          onLater={() => setRecapOpen(false)}
        />
      )}
    </div>
  );
}

function RecapLines({ recap }: { recap: Recap }) {
  const rows: [string, string][] = [
    ["被问到的问题", recap.asked.join("；")],
    ["回答欠佳之处", recap.weak.join("；")],
    ["面试官提及的信息", recap.revealed],
  ];
  return (
    <div className="mt-3 grid grid-cols-[112px_1fr] gap-x-4 gap-y-2">
      {rows
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k} className="contents">
            <span className="text-t2">{k}</span>
            <span>{v}</span>
          </div>
        ))}
    </div>
  );
}

function DiffCard({
  d,
  onOpen,
  onExplain,
}: {
  d: Difference;
  onOpen: (applicationID?: number, snapshotID?: number) => void;
  onExplain: () => void;
}) {
  const kind = diffKinds[d.kind] ?? { label: d.kind, icon: GitCompare };
  const Icon = kind.icon;
  const version = (label: number | undefined, appID?: number, snapID?: number) => (
    <button
      type="button"
      onClick={() => onOpen(appID, snapID)}
      className="inline-flex items-center gap-0.5 font-mono text-xs leading-5 whitespace-nowrap text-t2 underline decoration-[var(--mark)] underline-offset-3 outline-none hover:text-t1 focus-visible:outline-2 focus-visible:outline-t1"
    >
      {label ? `${day(label)} 版` : "此前"}
      <ArrowUpRight className="size-3.5" />
    </button>
  );
  return (
    <div className="grid grid-cols-[24px_1fr_auto] gap-x-3 gap-y-1 rounded-xl bg-bg-list py-3 pr-4 pl-3 shadow-[0_0_0_var(--hair)_var(--edge)]">
      <Icon className="mt-0.5 size-[18px] stroke-[1.5] text-t2" />
      <span className="flex items-center gap-2 font-medium">
        {d.experience}
        <span className="text-xs leading-4 font-normal text-t2">{kind.label}</span>
      </span>
      <div className="row-span-2 flex flex-col items-end justify-between gap-2">
        <span className="num leading-6 text-t2">{d.claim_code}</span>
        {d.kind === "number" && (
          <span className="inline-flex items-center gap-2">
            <Dot />
            <Button variant="secondary" onClick={onExplain}>
              准备说明
            </Button>
          </span>
        )}
      </div>
      <div className="col-start-2 mt-1 grid grid-cols-[72px_1fr] gap-x-3 gap-y-1">
        {version(d.previous_source.created_at, d.previous_source.application_id, d.previous_source.snapshot_id)}
        <span className="text-t2">{d.kind === "added" ? "未写入" : <Marked text={d.previous} ranges={d.previous_ranges} />}</span>
        {version(d.current_source.created_at, d.current_source.application_id, d.current_source.snapshot_id)}
        <span>
          <Marked text={d.current} ranges={d.current_ranges} />
        </span>
      </div>
    </div>
  );
}
