// 岗位（设计「scrape：岗位库」「rank：双向打分」，第 8 步 JOB-04、05、06、22、23；原型 f-look-b）。
// 列表按当前方向的分数排，疑似同一岗位折成一组；详情是两个分、各维度和引用的要点、JD 原文。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Star, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Avatar, Empty, ListDetail } from "@/components/layout";
import { SearchBox } from "@/components/layout";
import { ScoreRing } from "@/components/score-ring";
import { Segmented } from "@/components/segmented";
import { VirtualRows } from "@/components/virtual-rows";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { jobTypeLabel, message } from "@/pages/profile/catalog";
import { Applications, type Job, type JobDetail, type JobsGroup as Group, Jobs as jobsApi } from "@/mygo";
import { applicationStatusLabel, platformLabel, starred } from "./api";
import { ApplyRules } from "./ApplyRules";
import { CorrectScore } from "./CorrectScore";
import { Scores } from "./Scores";

type View = "all" | "starred";
// 能力档位和它引用的证据变了，简历分会撤回旧贡献、标「待重新打分」（第 14 步），所以这些表也要刷新
const tables = [
  "jobs",
  "job_scores",
  "companies",
  "targets",
  "settings",
  "skill_grades",
  "target_skills",
  "claims",
  "claim_sources",
];

export function Jobs() {
  const params = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [view, setView] = useState<View>("all");
  const [query, setQuery] = useState("");
  const list = useQuery({
    queryKey: ["jobs", view, query],
    queryFn: () =>
      jobsApi.list({ starred: view === "starred", query: query.trim() }),
    meta: { tables },
  });
  const groups = list.data ?? [];
  const selected = params.id ? Number(params.id) : groups[0]?.head.id;
  const open = (id: number) => navigate(`/jobs/${id}`);
  const refresh = () => client.invalidateQueries({ queryKey: ["jobs"] });

  const dismiss = async (id: number) => {
    await jobsApi.dismiss(id);
    await refresh();
  };

  return (
    <ListDetail
      hasSelection={!!params.id}
      onBack={() => navigate("/jobs")}
      listToolbar={
        <>
          <SearchBox value={query} onChange={setQuery} />
          <Segmented
            className="no-drag flex-none"
            value={view}
            options={[
              { value: "all", label: "全部" },
              { value: "starred", label: "收藏" },
            ]}
            onChange={setView}
          />
        </>
      }
      list={
        groups.length === 0 ? (
          <Empty>
            {list.isPending
              ? ""
              : view === "starred"
                ? "没有收藏的岗位"
                : "没有岗位"}
          </Empty>
        ) : (
          // 岗位可能上万条，长列表只渲染看得见的行（REL-08）
          <VirtualRows
            items={groups}
            render={(g) => (
              <JobRow
                key={g.head.id}
                group={g}
                selected={g.head.id === selected}
                onOpen={() => open(g.head.id)}
                onDismiss={() => dismiss(g.head.id)}
              />
            )}
          />
        )
      }
      detail={
        selected ? (
          <JobView key={selected} id={selected} onOpen={open} />
        ) : (
          <Empty>{list.isPending ? "" : "未选择岗位"}</Empty>
        )
      }
      detailToolbar={selected ? <DetailActions id={selected} /> : null}
    />
  );
}

function JobRow({
  group,
  selected,
  onOpen,
  onDismiss,
}: {
  group: Group;
  selected: boolean;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const job = group.head;
  const more = group.jobs.length - 1;
  return (
    // 「不考虑」悬停才出现（DESIGN.md「列表行」）；不能放进按钮里，所以整行用 div + 键盘可达的按钮
    <div
      className={cn(
        "group relative grid grid-cols-[36px_1fr_auto] items-center gap-x-3 rounded-lg p-3 transition-colors duration-120 ease-ui",
        selected ? "bg-sel" : "hover:bg-hover",
      )}
    >
      <button
        type="button"
        aria-selected={selected}
        onClick={onOpen}
        className="absolute inset-0 rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
        aria-label={`${job.company} ${job.title}`}
      />
      <Avatar>{job.company.slice(0, 1)}</Avatar>
      <span className="pointer-events-none min-w-0">
        <span className="flex items-center gap-1 font-medium">
          <span className="truncate">{job.title}</span>
          {starred(job) && (
            <Star
              className="size-3 flex-none fill-current stroke-0"
              aria-label="已收藏"
            />
          )}
        </span>
        <span className="block truncate text-t2">{rowSub(job)}</span>
      </span>
      <span className="pointer-events-none flex items-center gap-1">
        <Button
          variant="icon"
          aria-label="不考虑"
          title="不考虑"
          className="pointer-events-auto relative size-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={onDismiss}
        >
          <X />
        </Button>
        {more > 0 && <span className="num text-xs text-t2">+{more}</span>}
        <ScoreRing
          resume={job.excluded ? null : job.resume_score}
          target={job.excluded ? null : job.target_score}
        />
      </span>
    </div>
  );
}

function rowSub(job: Job) {
  if (job.status === "expired") return `${job.company} · 已过期`;
  if (job.excluded) return `${job.company} · 不符合要求`;
  if (job.needs_rescore) return `${job.company} · 待重新打分`;
  return [job.company, job.city].filter(Boolean).join(" · ");
}

function DetailActions({ id }: { id: number }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const job = useJob(id).data;
  const on = job ? starred(job) : false;
  const [error, setError] = useState<string>();
  if (!job) return null;
  const run = async (f: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await f();
      await client.invalidateQueries({ queryKey: ["jobs"] });
      await client.invalidateQueries({ queryKey: ["job", id] });
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <>
      {error && <span className="mr-2 truncate text-t2">{error}</span>}
      <Button
        variant="icon"
        className="no-drag"
        aria-label={on ? "取消收藏" : "收藏"}
        aria-pressed={on}
        title={on ? "取消收藏" : "收藏"}
        onClick={() => run(() => (on ? jobsApi.unstar(id) : jobsApi.star(id)))}
      >
        <Star className={cn(on && "fill-current text-t1")} />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="icon"
            className="no-drag"
            aria-label="更多"
            title="更多"
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {job.url && (
            <DropdownMenuItem
              onSelect={() => run(() => jobsApi.openSource(job.url ?? ""))}
            >
              打开原网页
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() =>
              run(() =>
                job.company_starred
                  ? jobsApi.unstarCompany(job.company_id)
                  : jobsApi.starCompany(job.company_id),
              )
            }
          >
            {job.company_starred
              ? `取消收藏${job.company}`
              : `收藏${job.company}`}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => run(() => jobsApi.rescore(id))}>
            重新打分
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate(`/jobs/${id}?correct=1`)}>
            纠正分数…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate(`/jobs/${id}?edit=referral`)}>
            填写内推码…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate(`/jobs/${id}?edit=rules`)}>
            从公告提取校招规则…
          </DropdownMenuItem>
          {job.status === "open" ? (
            <DropdownMenuItem
              onSelect={() =>
                run(async () => {
                  await jobsApi.dismiss(id);
                  navigate("/jobs");
                })
              }
            >
              不考虑
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => run(() => jobsApi.restore(id))}>
              移回岗位列表
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {!job.excluded && (
        <Button
          variant="primary"
          className="no-drag"
          onClick={() =>
            run(async () => {
              // 投递：建一份草稿投递（这个岗位、当前方向），按这份 JD 排定制简历，然后去投递页
              const r = await Applications.add({
                jd: job.jd || undefined,
                url: job.url || undefined,
                company: job.company,
                title: job.title,
                status: "draft",
                channel: job.platform === "boss" ? "boss" : "official",
                duplicate: "update",
                job_id: id,
                resume: { mode: "tailor" },
              });
              if (r.application) navigate(`/applications/${r.application.id}`);
              else if (r.kind === "need_jd") throw new Error("这个岗位没有岗位描述，请在投递页添加时贴上 JD");
            })
          }
        >
          投递
        </Button>
      )}
    </>
  );
}

function useJob(id: number) {
  return useQuery({
    queryKey: ["job", id],
    queryFn: () => jobsApi.get(id),
    meta: { tables },
  });
}

function JobView({ id, onOpen }: { id: number; onOpen: (id: number) => void }) {
  const job = useJob(id);
  useEffect(() => {
    jobsApi.touch(id).catch(() => {});
  }, [id]);
  if (!job.data) return <Empty>{job.isError ? message(job.error) : ""}</Empty>;
  return <JobBody job={job.data} onOpen={onOpen} />;
}

function JobBody({
  job,
  onOpen,
}: {
  job: JobDetail;
  onOpen: (id: number) => void;
}) {
  const excluded = job.excluded;
  const meta = [
    job.company,
    job.city,
    job.job_type ? jobTypeLabel[job.job_type] : "",
    platformLabel(job.platform),
    ...(job.score_detail?.tags ?? []),
  ].filter(Boolean);
  return (
    <div className="mx-auto max-w-[720px]">
      <div className="flex items-center gap-4">
        <span className="grid size-12 flex-none place-items-center rounded-xl bg-fill text-lg font-semibold text-t2">
          {job.company.slice(0, 1)}
        </span>
        <div className="min-w-0">
          <h1 className="m-0 text-lg leading-6 font-semibold">{job.title}</h1>
          <div className="mt-1 text-t2">{meta.join(" · ")}</div>
        </div>
        <ScoreRing
          className="ml-auto flex-none"
          size={64}
          resume={excluded ? null : job.resume_score}
          target={excluded ? null : job.target_score}
        />
      </div>
      <Notices job={job} />
      <ApplyRules job={job} />
      <CorrectScore job={job} />
      <Scores job={job} />
      {job.jd ? <JD text={job.jd} /> : null}
      {job.related.length > 0 && (
        <Block title="同一岗位的其他来源">
          {job.related.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onOpen(s.id)}
              className="-mx-3 flex w-[calc(100%+24px)] items-center justify-between rounded-lg px-3 py-2 text-left hover:bg-hover"
            >
              <span className="truncate">
                {[platformLabel(s.platform), s.city]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              <span className="num text-xs text-t2">{ymd(s.fetched_at)}</span>
            </button>
          ))}
        </Block>
      )}
      <div className="mt-12 text-xs leading-4 text-t2">{sourceLine(job)}</div>
    </div>
  );
}

// 过期、打不开、投过同一家、网申截止：都是一行 --t2，不加框
function Notices({ job }: { job: JobDetail }) {
  const lines: string[] = [];
  if (job.status === "expired")
    lines.push(job.check_state === "deadline" ? "网申已截止" : "岗位已关闭");
  else if (job.check_state === "unreachable")
    lines.push(
      `页面暂时打不开${job.checked_at ? `（${md(job.checked_at)} 检查）` : ""}`,
    );
  if (job.status === "archived") lines.push("已归档");
  if (job.needs_rescore) lines.push("能力档位已变化，分数待重新打分");
  if (job.deadline && job.status === "open")
    lines.push(`网申截止 ${ymd(job.deadline)}`);
  const applied = job.recent_application;
  if (applied)
    lines.push(
      `${ymd(applied.applied_at)} 投过${job.company}的「${applied.title}」 · ${applicationStatusLabel(applied.status)}`,
    );
  if (lines.length === 0) return null;
  return (
    <div className="mt-4 flex flex-col gap-1 text-t2">
      {lines.map((l) => (
        <div key={l}>{l}</div>
      ))}
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-12">
      <h4 className="m-0 mb-2 text-sm font-semibold">{title}</h4>
      {children}
    </section>
  );
}

// JD 原样显示：保留换行；「岗位职责：」这类单独一行的小标题加粗
function JD({ text }: { text: string }) {
  const lines = text
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  return (
    <section className="mt-12 flex flex-col gap-1 select-text">
      {lines.map((l, i) =>
        /^[^，。,.；;]{2,12}[：:]$/.test(l) ? (
          <h4
            key={i}
            className={cn("m-0 text-sm font-semibold", i > 0 && "mt-5")}
          >
            {l.replace(/[：:]$/, "")}
          </h4>
        ) : (
          <p key={i} className="m-0">
            {l}
          </p>
        ),
      )}
    </section>
  );
}

function sourceLine(job: JobDetail) {
  const how: Record<string, string> = {
    collect: "采集",
    search: "联网搜索",
    csv: "CSV 导入",
    manual: "手动添加",
    browser: "浏览时收进",
  };
  return `${platformLabel(job.platform)} · ${how[job.source] ?? ""} · ${ymd(job.created_at)}`;
}

export const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const md = (ms: number) => ymd(ms).slice(5);
