// 岗位（设计「scrape：岗位库」「rank：双向打分」，第 8 步 JOB-04、05、06、22、23；原型 f-look-b）。
// 列表按当前方向的分数排，疑似同一岗位折成一组；详情是两个分、各维度和引用的要点、JD 原文。
// 12-02：列表可「选择」多个 BOSS 岗位后「打招呼」，按每个岗位写一句，按设置 · 自动化的级别发送或等你确认；详情标题下显示薪资。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Ellipsis, ListFilter, Star, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { Avatar, Empty, ListDetail } from "@/components/layout";
import { SearchBox } from "@/components/layout";
import { ScoreRing } from "@/components/score-ring";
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
import {
  Applications,
  type JDFields,
  type Job,
  type JobDetail,
  type JobsGroup as Group,
  Jobs as jobsApi,
  Outreach,
  type Range,
} from "@/mygo";
import { applicationStatusLabel, platformLabel, starred } from "./api";
import { ApplyRules } from "./ApplyRules";
import { CorrectScore } from "./CorrectScore";
import { Scores } from "./Scores";
import { JobsViews } from "./views";

type View = "all" | "starred";
// 招呼后的跟进（12-02 C1）：等回复、已回复；3 天没回的自动归档，这里能翻出来看
type Follow = "" | "waiting" | "replied" | "archived";
const followLabel: Record<Follow, string> = { "": "全部岗位", waiting: "等回复", replied: "已回复", archived: "已归档" };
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
  // 从「校招」切回来时带着要看的是全部还是收藏
  const location = useLocation();
  const [view, setView] = useState<View>(() =>
    (location.state as { view?: View } | null)?.view === "starred" ? "starred" : "all",
  );
  const [query, setQuery] = useState("");
  const [follow, setFollow] = useState<Follow>("");
  // 选择模式：勾 BOSS 岗位，底下一条「打招呼」；发出去之后底下换成这一批的进度
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const [batch, setBatch] = useState<{ task: number; count: number }>();
  const list = useQuery({
    queryKey: ["jobs", view, query, follow],
    queryFn: () =>
      jobsApi.list({
        starred: view === "starred",
        query: query.trim(),
        reply_state: follow === "waiting" || follow === "replied" ? follow : undefined,
        archived: follow === "archived" ? true : undefined,
      }),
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
          <JobsViews value={view} onChange={setView} />
          <FollowFilter value={follow} onChange={setFollow} />
          <Button
            variant="text"
            className="no-drag flex-none"
            onClick={() => {
              setPicking(!picking);
              setPicked([]);
            }}
          >
            {picking ? "完成" : "选择"}
          </Button>
        </>
      }
      listFooter={
        picking ? (
          <GreetBar
            count={picked.length}
            onGreet={async () => {
              const task = await Outreach.greet(picked);
              setBatch({ task, count: picked.length });
              setPicking(false);
              setPicked([]);
            }}
          />
        ) : batch ? (
          <BatchStatus key={batch.task} {...batch} onClose={() => setBatch(undefined)} />
        ) : null
      }
      list={
        groups.length === 0 ? (
          <Empty>
            {list.isPending
              ? ""
              : follow
                ? `没有${followLabel[follow]}的岗位`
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
                pick={
                  picking
                    ? {
                        on: picked.includes(g.head.id),
                        allowed: g.head.platform === "boss",
                        toggle: () =>
                          setPicked((p) =>
                            p.includes(g.head.id) ? p.filter((x) => x !== g.head.id) : [...p, g.head.id],
                          ),
                      }
                    : undefined
                }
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
  pick,
}: {
  group: Group;
  selected: boolean;
  onOpen: () => void;
  onDismiss: () => void;
  pick?: { on: boolean; allowed: boolean; toggle: () => void };
}) {
  const job = group.head;
  const more = group.jobs.length - 1;
  const off = pick && !pick.allowed;
  return (
    // 「不考虑」悬停才出现（DESIGN.md「列表行」）；不能放进按钮里，所以整行用 div + 键盘可达的按钮
    <div
      className={cn(
        "group relative grid grid-cols-[36px_1fr_auto] items-center gap-x-3 rounded-lg p-3 transition-colors duration-120 ease-ui",
        pick ? (pick.on ? "bg-sel" : !off && "hover:bg-hover") : selected ? "bg-sel" : "hover:bg-hover",
        off && "opacity-50",
      )}
      title={off ? "只有 BOSS 岗位能打招呼" : undefined}
    >
      <button
        type="button"
        aria-selected={pick ? pick.on : selected}
        disabled={off}
        onClick={pick ? pick.toggle : onOpen}
        className="absolute inset-0 rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
        aria-label={`${job.company} ${job.title}`}
      />
      {pick ? (
        <span
          className={cn(
            "grid size-[22px] place-items-center justify-self-center rounded-full transition-colors duration-120 ease-ui",
            pick.on ? "bg-t1 text-on-ink" : "shadow-[inset_0_0_0_1.5px_var(--edge)]",
          )}
        >
          {pick.on && <Check className="size-3.5 stroke-[2.5]" />}
        </span>
      ) : (
        <Avatar>{job.company.slice(0, 1)}</Avatar>
      )}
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
        {!pick && (
          <Button
            variant="icon"
            aria-label="不考虑"
            title="不考虑"
            className="pointer-events-auto relative size-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            onClick={onDismiss}
          >
            <X />
          </Button>
        )}
        {more > 0 && <span className="num text-xs text-t2">+{more}</span>}
        <ScoreRing
          resume={job.excluded ? null : job.resume_score}
          target={job.excluded ? null : job.target_score}
        />
      </span>
    </div>
  );
}

// 选择模式底下一条：选了几个、「打招呼」
function GreetBar({ count, onGreet }: { count: number; onGreet: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div className="flex flex-none items-center gap-2 px-4 py-2.5 shadow-[inset_0_1px_0_var(--divider)]">
      <span className={cn("min-w-0 flex-1 truncate", error ? "text-seal" : "text-t2")}>
        {error ?? (count > 0 ? `已选 ${count} 个岗位` : "勾选要打招呼的 BOSS 岗位")}
      </span>
      <Button
        variant="primary"
        disabled={busy || count === 0}
        onClick={async () => {
          setBusy(true);
          setError(undefined);
          try {
            await onGreet();
          } catch (e) {
            setError(message(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        打招呼
      </Button>
    </div>
  );
}

// 这一批招呼语的进度：写好了就指到「待处理」里那张卡片
const draftState: Record<string, string> = {
  confirmed: "已发送",
  queued: "待确认",
  draft: "草稿",
  ready_to_fill: "待你发送",
  staged: "已填好，等你按发送",
  needs_edit: "需修改",
  quota: "额度用完",
  stale: "岗位已变",
  stopped: "已停下",
  skipped: "已跳过",
};

function BatchStatus({ task, count, onClose }: { task: number; count: number; onClose: () => void }) {
  const navigate = useNavigate();
  const result = useQuery({
    queryKey: ["greet-result", task],
    queryFn: () => Outreach.result(task),
    // 草稿和进度存在 settings 里
    meta: { tables: ["tasks", "proposals", "settings"] },
  }).data;
  const drafts = result?.drafts ?? [];
  const tally = new Map<string, number>();
  for (const d of drafts) tally.set(d.status, (tally.get(d.status) ?? 0) + 1);
  // 额度用完的那张优先：剩下的没发，要你决定
  const card = result?.hold_card_id ?? result?.proposal_id ?? result?.draft_card_id;
  const summary =
    drafts.length < count
      ? `正在写招呼语 ${drafts.length}/${count}`
      : [...tally].map(([s, n]) => `${draftState[s] ?? s} ${n}`).join(" · ");
  const skipped = drafts.filter((d) => d.reason).map((d) => d.reason);
  return (
    <div className="flex flex-none items-center gap-2 px-4 py-2.5 shadow-[inset_0_1px_0_var(--divider)]">
      <span className="min-w-0 flex-1 truncate text-t2" title={skipped.join("\n") || undefined}>
        {summary}
      </span>
      {card ? (
        <Button variant="secondary" onClick={() => navigate(`/inbox/${card}`)}>
          {result?.hold_card_id ? "查看" : result?.proposal_id ? "去确认" : "看草稿"}
        </Button>
      ) : null}
      <Button variant="icon" aria-label="关闭" className="size-7" onClick={onClose}>
        <X />
      </Button>
    </div>
  );
}

function FollowFilter({ value, onChange }: { value: Follow; onChange: (v: Follow) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="icon"
          className={cn("no-drag flex-none", value && "bg-sel text-t1")}
          aria-label={`筛选：${followLabel[value]}`}
          title={`筛选：${followLabel[value]}`}
        >
          <ListFilter />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        {(Object.keys(followLabel) as Follow[]).map((k) => (
          <DropdownMenuItem key={k} onSelect={() => onChange(k)}>
            <span className="flex-1">{followLabel[k]}</span>
            {k === value && <Check className="size-3.5" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// 打过招呼的岗位在第二行标出跟进状态
function replyText(job: Job) {
  if (job.status === "archived") return job.archive_reason ? `已归档 · ${job.archive_reason}` : "已归档";
  if (job.reply_state === "replied") return "已回复";
  if (job.reply_state === "no_reply") return "3 天未回复";
  if (job.reply_state === "waiting") return job.greeted_at ? `${md(job.greeted_at)} 打过招呼 · 等回复` : "等回复";
  return "";
}

function rowSub(job: Job) {
  const reply = replyText(job);
  if (reply) return `${job.company} · ${reply}`;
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
    payText(job.jd_fields),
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
      {job.jd ? <JD text={job.jd} /> : <SummaryOnly job={job} />}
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
// 只采到列表摘要、没有职位描述（12-02：后台读 BOSS 详情还不成功）：说清楚，给一条手动补的路
function SummaryOnly({ job }: { job: JobDetail }) {
  const [error, setError] = useState<string>();
  if (!job.url) return null;
  return (
    <section className="mt-12">
      <p className="m-0 text-t2">
        只采到了列表摘要，还没有职位描述。在浏览器里打开原网页，点顶上的「收进岗位库」，读到后会重新打分。
      </p>
      <div className="mt-3 flex items-center gap-3">
        <Button
          variant="secondary"
          onClick={() => jobsApi.openSource(job.url ?? "").catch((e) => setError(message(e)))}
        >
          打开原网页
        </Button>
        {error && <span className="text-seal">{error}</span>}
      </div>
    </section>
  );
}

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

// 薪资：月薪按千元（15–25K），实习日薪按元（200–300 元/天）；没读到就不显示
function payText(f: JDFields | null) {
  const range = (r: Range) => (r.min === r.max ? `${r.min}` : `${r.min}–${r.max}`);
  if (f?.daily_pay) return `${range(f.daily_pay)} 元/天`;
  if (f?.salary) return `${range(f.salary)}K`;
  return "";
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
