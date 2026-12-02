// 投递（设计「apply：投递」，第 9 步 APP-08～14、19；原型 app/application、r9/apps-add、r10/apply-dup）。
// 列表按状态分组；详情是进度、时间线和投递时冻结的快照；右上「添加」补录或新建一份投递。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronsUpDown,
  FileText,
  Mail,
  MessageSquare,
  Plus,
  Send,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Avatar, Empty, GroupLabel, ListDetail, Row, SearchBox } from "@/components/layout";
import { Segmented } from "@/components/segmented";
import { Sheet } from "@/components/sheet";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  type AddInput,
  type AddResult,
  Applications as appsApi,
  Resume as resumeApi,
  type ApplicationsDetail,
  type Summary,
} from "@/mygo";
import { applicationStatusLabel, platformLabel } from "@/pages/jobs/api";
import { message } from "@/pages/profile/catalog";

const tables = ["applications", "application_events", "snapshots", "jobs", "companies"];

// 列表分组：进行中的在上，结束的在下
const groups: { label: string; statuses: string[] }[] = [
  { label: "Offer", statuses: ["offer", "intent"] },
  { label: "面试", statuses: ["interviewing"] },
  { label: "测评", statuses: ["assessment"] },
  { label: "已投", statuses: ["applied", "greeted"] },
  { label: "草稿", statuses: ["draft"] },
  { label: "结束", statuses: ["accepted", "declined", "rejected", "closed"] },
];

// 页面上可以手动改到的状态（BOSS 才有「已打招呼」，由打招呼流程写入）
const manualStatuses = ["draft", "applied", "assessment", "interviewing", "intent", "offer", "accepted", "declined", "rejected", "closed"];

const channels = [
  { value: "official", label: "官网" },
  { value: "boss", label: "BOSS" },
  { value: "referral", label: "内推" },
  { value: "talk", label: "宣讲会" },
];
const channelLabel = (c: string) => channels.find((x) => x.value === c)?.label ?? platformLabel(c);

function day(ms?: number | null) {
  if (!ms) return "";
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function Applications() {
  const params = useParams();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const list = useQuery({ queryKey: ["applications"], queryFn: () => appsApi.list(), meta: { tables } });
  const q = query.trim();
  const rows = (list.data ?? []).filter((a) => !q || a.title.includes(q) || a.company.includes(q));
  const selected = params.id ? Number(params.id) : rows[0]?.id;

  return (
    <>
      <ListDetail
        hasSelection={!!params.id}
        onBack={() => navigate("/applications")}
        listToolbar={
          <>
            <SearchBox value={query} onChange={setQuery} />
            <Button variant="icon" className="no-drag flex-none" aria-label="添加投递" title="添加投递" onClick={() => setAdding(true)}>
              <Plus />
            </Button>
          </>
        }
        list={
          rows.length === 0 ? (
            <Empty>{list.isPending ? "" : list.isError ? message(list.error) : "没有投递"}</Empty>
          ) : (
            groups.map((g, i) => {
              const items = rows.filter((a) => g.statuses.includes(a.status));
              if (items.length === 0) return null;
              return (
                <div key={g.label} className={cn(i === 0 && "[&>div:first-child]:pt-2")}>
                  <GroupLabel count={items.length}>{g.label}</GroupLabel>
                  {items.map((a) => (
                    <Row
                      key={a.id}
                      selected={a.id === selected}
                      onClick={() => navigate(`/applications/${a.id}`)}
                      lead={<Avatar>{a.company.slice(0, 1)}</Avatar>}
                      title={a.title}
                      sub={a.company}
                      meta={day(a.applied_at ?? a.updated_at)}
                    />
                  ))}
                </div>
              );
            })
          )
        }
        detailToolbar={selected ? <DetailActions key={selected} id={selected} /> : null}
        detail={selected ? <ApplicationView key={selected} id={selected} /> : <Empty>{list.isPending ? "" : "未选择投递"}</Empty>}
      />
      <AddSheet open={adding} onOpenChange={setAdding} onAdded={(id) => navigate(`/applications/${id}`)} />
    </>
  );
}

function useDetail(id: number) {
  return useQuery({ queryKey: ["application", id], queryFn: () => appsApi.detail(id), meta: { tables } });
}

function DetailActions({ id }: { id: number }) {
  const client = useQueryClient();
  const d = useDetail(id).data;
  const [error, setError] = useState<string>();
  if (!d) return null;
  const run = async (f: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await f();
      await client.invalidateQueries({ queryKey: ["applications"] });
      await client.invalidateQueries({ queryKey: ["application", id] });
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <>
      {error && <span className="mr-2 truncate text-t2">{error}</span>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button className="no-drag gap-1 pr-2">
            {applicationStatusLabel(d.status)}
            <ChevronsUpDown className="size-3.5 text-t2" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {manualStatuses.map((s) => (
            <DropdownMenuItem key={s} disabled={s === d.status} onSelect={() => run(() => appsApi.updateStatus(id, s, "", 0))}>
              {applicationStatusLabel(s)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {d.status === "draft" && d.url && d.platform !== "boss" && (
        <Button variant="primary" className="no-drag" onClick={() => run(() => appsApi.startApply(id))}>
          网申
        </Button>
      )}
    </>
  );
}

// 时间线的图标：按依据和状态
function eventIcon(to: string, basis: string): LucideIcon {
  if (basis === "email") return Mail;
  if (basis === "chat" || to === "greeted") return MessageSquare;
  if (to === "applied") return Send;
  return FileText;
}

const basisLabel: Record<string, string> = {
  manual: "你改的",
  email: "邮件",
  chat: "聊天",
  assistant: "助手",
  apply: "网申",
  boss: "BOSS",
};

const snapshotName: Record<string, string> = {
  jd: "JD 快照",
  resume: "投递时的简历.pdf",
  form: "表单内容",
  greeting: "招呼语",
};

function ApplicationView({ id }: { id: number }) {
  const detail = useDetail(id);
  const d = detail.data;
  if (!d) return <Empty>{detail.isPending ? "" : "找不到这份投递"}</Empty>;
  return (
    <div className="mx-auto max-w-[640px]">
      <div className="flex items-center gap-3">
        <Avatar>{d.company.slice(0, 1)}</Avatar>
        <div className="min-w-0">
          <h1 className="truncate text-xl leading-7 font-semibold">{d.title}</h1>
          <div className="truncate text-t2">{[d.company, channelLabel(d.channel)].filter(Boolean).join(" · ")}</div>
        </div>
      </div>
      <Steps d={d} />
      <Timeline d={d} />
      <Files d={d} />
    </div>
  );
}

// 三步：投出去 → 现在在哪一关 → 结果
function Steps({ d }: { d: ApplicationsDetail }) {
  const ended = ["accepted", "declined", "rejected", "closed", "offer"].includes(d.status);
  const middle = ["assessment", "interviewing", "intent"].includes(d.status);
  const steps = [
    { label: d.status === "draft" ? "未投递" : d.status === "greeted" ? "已打招呼" : "已投递", done: d.status !== "draft", now: d.status === "draft" || d.status === "applied" || d.status === "greeted" },
    { label: middle ? applicationStatusLabel(d.status) : "测评 / 面试", done: ended, now: middle },
    { label: ended ? applicationStatusLabel(d.status) : "结果", done: false, now: ended },
  ];
  return (
    <div className="mt-8 grid grid-cols-3 gap-2">
      {steps.map((s, i) => (
        <div key={i} className="flex flex-col gap-2">
          <i className={cn("h-1 rounded-full", s.done || s.now ? "bg-t1" : "bg-fill", s.now && !s.done && "opacity-60")} />
          <span className={cn(s.now ? "font-medium text-t1" : "text-t2")}>{s.label}</span>
        </div>
      ))}
    </div>
  );
}

function Timeline({ d }: { d: ApplicationsDetail }) {
  const events = [...d.events].sort((a, b) => a.confirmed_at - b.confirmed_at);
  if (events.length === 0) return null;
  return (
    <div className="mt-8 grid grid-cols-[48px_18px_1fr] items-start gap-x-3 gap-y-3.5">
      {events.map((e) => {
        const Icon = eventIcon(e.to_status, e.basis);
        return (
          <div key={e.id} className="contents">
            <span className="num font-mono text-xs leading-5 text-t2">{day(e.confirmed_at)}</span>
            <Icon className="mt-0.5 size-[18px] stroke-[1.5] text-t2" />
            <span className="min-w-0">
              <span className="block">
                {applicationStatusLabel(e.to_status)}
                {basisLabel[e.basis] && <span className="text-t2"> · {basisLabel[e.basis]}</span>}
              </span>
              {e.quote && <span className="block truncate text-t2">「{e.quote}」</span>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// 快照分版本（APP-12）：一行一类文件，点名字打开当前选中的那一版；有多版时点「第 N 版」切换，备面跟着用选中的版本
function Files({ d }: { d: ApplicationsDetail }) {
  const client = useQueryClient();
  const [error, setError] = useState<string>();
  const rows = d.versions.flatMap((v) => {
    const pick = v.items.find((it) => it.id === v.selected_id) ?? v.items[0];
    return pick ? [{ pick, all: v.items }] : [];
  });
  if (rows.length === 0) return null;
  const run = async (fn: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <div className="mt-8 flex flex-col gap-1 pt-5 shadow-[inset_0_var(--hair)_0_var(--edge)]">
      {rows.map(({ pick: s, all }) => (
        <div key={s.kind} className="-mx-2 grid h-9 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg px-2 transition-colors duration-120 ease-ui hover:bg-hover">
          <button
            type="button"
            onClick={() => run(() => appsApi.openSnapshot(d.id, s.id, s.kind))}
            className="grid h-9 grid-cols-[48px_18px_1fr] items-center gap-x-3 text-left outline-none focus-visible:outline-2 focus-visible:outline-t1"
          >
            <span className="num font-mono text-xs text-t2">{day(s.created_at)}</span>
            {s.kind === "greeting" ? (
              <MessageSquare className="size-[18px] stroke-[1.5] text-t2" />
            ) : (
              <FileText className="size-[18px] stroke-[1.5] text-t2" />
            )}
            <span className="truncate">{snapshotName[s.kind] ?? s.kind}</span>
          </button>
          {all.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger className="num rounded-md px-1 font-mono text-xs leading-5 text-t2 outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-t1">
                第 {s.version} 版 / 共 {all.length} 版
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {[...all]
                  .sort((a, b) => b.version - a.version)
                  .map((v) => (
                    <DropdownMenuItem
                      key={v.id}
                      disabled={v.id === s.id}
                      onSelect={() =>
                        run(async () => {
                          await appsApi.selectSnapshot(d.id, v.kind, v.id);
                          await client.invalidateQueries({ queryKey: ["application", d.id] });
                        })
                      }
                    >
                      <span className="num font-mono text-xs">第 {v.version} 版</span>
                      <span className="ml-auto pl-4 text-t2">{day(v.created_at)}</span>
                    </DropdownMenuItem>
                  ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      ))}
      {error && <div className="mt-2 text-t2">{error}</div>}
    </div>
  );
}

// ---- 添加投递 ----

type ResumeMode = "tailor" | "pdf" | "existing";

function AddSheet({
  open,
  onOpenChange,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: (id: number) => void;
}) {
  const client = useQueryClient();
  const [url, setURL] = useState("");
  const [jd, setJD] = useState("");
  const [company, setCompany] = useState("");
  const [title, setTitle] = useState("");
  const [applied, setApplied] = useState<"no" | "yes">("no");
  const [channel, setChannel] = useState("official");
  const [mode, setMode] = useState<ResumeMode>("tailor");
  const [pdf, setPDF] = useState("");
  const [version, setVersion] = useState<number>();
  const versions = useQuery({ queryKey: ["resume", "list"], queryFn: () => resumeApi.list(), enabled: open, meta: { tables: ["resume_versions"] } }).data;
  const versionOptions = [
    ...(versions?.master ? [{ id: versions.master.id, label: "母版" }] : []),
    ...(versions?.tailored ?? []).map((r) => ({ id: r.id, label: `${r.company} · ${r.title}` })),
  ];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<AddResult>();
  const [key] = useState(() => crypto.randomUUID());

  const reset = () => {
    setURL("");
    setJD("");
    setCompany("");
    setTitle("");
    setApplied("no");
    setChannel("official");
    setMode("tailor");
    setPDF("");
    setVersion(undefined);
    setError(undefined);
    setResult(undefined);
  };

  const submit = async (extra: Partial<AddInput> = {}) => {
    setBusy(true);
    setError(undefined);
    try {
      const input: AddInput = {
        url: url.trim() || undefined,
        jd: jd.trim() || undefined,
        company: company.trim() || undefined,
        title: title.trim() || undefined,
        status: applied === "yes" ? "applied" : "draft",
        channel,
        resume:
          mode === "pdf"
            ? { mode, pdf_path: pdf, ...(result?.pdf ? { pdf_import_id: result.pdf.import_id, confirmed: true } : {}) }
            : mode === "existing"
              ? { mode, version_id: version ?? versionOptions[0]?.id }
              : { mode: "tailor" },
        request_key: key,
        ...extra,
      };
      const r = await appsApi.add(input);
      setResult(r);
      if ((r.kind === "added" || r.kind === "tailor_queued") && r.application) {
        await client.invalidateQueries({ queryKey: ["applications"] });
        onOpenChange(false);
        reset();
        onAdded(r.application.id);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const choosePDF = async () => {
    const path = await appsApi.choosePDF();
    if (path) setPDF(path);
  };

  if (result?.kind === "duplicates" && result.candidates?.length) {
    const c = result.candidates[0]!;
    return (
      <Sheet
        open={open}
        onOpenChange={(v) => {
          onOpenChange(v);
          if (!v) reset();
        }}
        title={
          <>
            <span className="size-2 rounded-full bg-seal" />
            岗位库中已有同名岗位
          </>
        }
        actions={
          <>
            <Button variant="text" onClick={() => setResult(undefined)}>
              返回
            </Button>
            <Button disabled={busy} onClick={() => submit({ duplicate: "new" })}>
              新建岗位
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => submit({ duplicate: "update", job_id: c.job_id })}>
              更新已有岗位
            </Button>
          </>
        }
      >
        <div className="mt-5 flex items-center gap-3 rounded-xl bg-fill p-3">
          <Avatar>{c.company.slice(0, 1)}</Avatar>
          <span className="min-w-0">
            <span className="block truncate font-medium">{[c.company, c.title, c.city].filter(Boolean).join(" · ")}</span>
            <span className="block truncate text-t2">
              {platformLabel(c.platform)}
              {c.application_id ? " · 已有投递" : " · 未投递"}
            </span>
          </span>
        </div>
        <p className="mt-4 text-t2">更新已有岗位会补充本次的链接和 JD，保留打分与历史；新建岗位则作为另一条记录分别打分。</p>
        {error && <div className="mt-3 text-t2">{error}</div>}
      </Sheet>
    );
  }

  const review = result?.kind === "review_pdf" ? result.pdf : undefined;
  return (
    <Sheet
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) reset();
      }}
      title="添加投递"
      actions={
        <>
          <Button variant="text" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" disabled={busy || (!url.trim() && !jd.trim()) || (mode === "pdf" && !pdf)} onClick={() => submit()}>
            {review ? "确认并添加" : "添加"}
          </Button>
        </>
      }
    >
      <div className="mt-6 grid grid-cols-[56px_1fr] items-start gap-x-3 gap-y-4">
        <Label>链接</Label>
        <input aria-label="链接" value={url} onChange={(e) => setURL(e.target.value)} className={cn(field, "font-mono text-[13px]")} />
        <Label>JD</Label>
        <textarea aria-label="JD" value={jd} onChange={(e) => setJD(e.target.value)} rows={5} className={cn(field, "h-28 resize-none py-1.5 leading-5")} />
        {(result?.kind === "need_details" || company || title) && (
          <>
            <Label>公司</Label>
            <input aria-label="公司" value={company} onChange={(e) => setCompany(e.target.value)} className={field} />
            <Label>岗位</Label>
            <input aria-label="岗位" value={title} onChange={(e) => setTitle(e.target.value)} className={field} />
          </>
        )}
        <Label>状态</Label>
        <span>
          <Segmented
            value={applied}
            options={[
              { value: "no", label: "还没投" },
              { value: "yes", label: "已投" },
            ]}
            onChange={setApplied}
          />
        </span>
        <Label>渠道</Label>
        <span>
          <Segmented value={channel} options={channels} onChange={setChannel} />
        </span>
        <Label>简历</Label>
        <div role="radiogroup" aria-label="简历" className="flex flex-col">
          <Radio on={mode === "tailor"} onClick={() => setMode("tailor")}>按这份 JD 生成定制简历</Radio>
          <Radio on={mode === "pdf"} onClick={() => setMode("pdf")}>
            上传当时投的 PDF
            {mode === "pdf" && (
              <span className="ml-2 min-w-0 truncate text-t2" onClick={(e) => e.stopPropagation()}>
                <Button variant="text" size="sm" onClick={choosePDF}>
                  {pdf ? pdf.split("/").pop() : "选择文件"}
                </Button>
              </span>
            )}
          </Radio>
          <Radio on={mode === "existing"} onClick={() => setMode("existing")}>
            使用已有版本
            {mode === "existing" && versionOptions.length > 0 && (
              <span className="ml-2 min-w-0" onClick={(e) => e.stopPropagation()}>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="text" size="sm" className="gap-0.5">
                      {versionOptions.find((v) => v.id === version)?.label ?? versionOptions[0]?.label}
                      <ChevronsUpDown className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {versionOptions.map((v) => (
                      <DropdownMenuItem key={v.id} onSelect={() => setVersion(v.id)}>
                        {v.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>
            )}
          </Radio>
        </div>
      </div>
      {result?.kind === "need_jd" && <Note>这个链接读不到完整的岗位描述，请把 JD 贴在上面。</Note>}
      {result?.kind === "need_details" && <Note>请补上公司和岗位名称。</Note>}
      {review && (
        <div className="mt-4 rounded-xl bg-fill p-3">
          <div className="font-medium">核对 PDF 里读出的经历</div>
          <div className="mt-2 flex max-h-40 flex-col gap-1 overflow-y-auto">
            {review.lines.map((l) => (
              <div key={l.number} className="flex items-start gap-2">
                {l.needs_review && <span className="mt-2 size-2 flex-none rounded-full bg-seal" aria-label="需核对" />}
                <span className={cn(!l.needs_review && "text-t2")}>{l.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {error && <Note>{error}</Note>}
    </Sheet>
  );
}

const field = "h-8 w-full min-w-0 rounded-lg bg-fill px-2.5 outline-none focus-visible:outline-2 focus-visible:outline-t1";

function Label({ children }: { children: string }) {
  return <span className="leading-8 text-t2">{children}</span>;
}

function Note({ children }: { children: React.ReactNode }) {
  return <div className="mt-4 text-t2">{children}</div>;
}

function Radio({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <div
      role="radio"
      aria-checked={on}
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => (e.key === " " || e.key === "Enter") && onClick()}
      className="flex h-8 cursor-default items-center gap-2.5 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-t1"
    >
      <i
        className={cn(
          "size-4 flex-none rounded-full",
          on ? "shadow-[inset_0_0_0_5px_var(--t1)]" : "shadow-[inset_0_0_0_1.5px_var(--ring-b)]",
        )}
      />
      {children}
    </div>
  );
}
