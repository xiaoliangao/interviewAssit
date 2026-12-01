// 面经（第 11 步 K；原型 r4/library「按投递归纳」、r4/library-q「题目详情」）。
// /library、/library/:appId：左边是当前方向的正式投递（待面试在前），右边是这份投递的归纳；
// /library/:appId/q/:questionId?：左边换成这份投递的全部题目（按类别分组），右边是题目详情。
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowUpRight, ChevronRight, CircleAlert, Ellipsis, Eye, LoaderCircle, Search } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { Route, Routes, useNavigate, useParams } from "react-router";
import { Avatar, Empty, GroupLabel, ListDetail, Row, SearchBox } from "@/components/layout";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { type ApplicationBrief, type ApplicationSummary, Library as api, type PersonalNote, type QuestionDetail } from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { useTargets } from "@/pages/profile/Target";
import { ImportSheet, NoteSheet, QuestionSheet } from "./sheets";
import {
  day,
  dayTime,
  experienceKindLabel,
  kindLabel,
  openSource,
  questionSub,
  sourceTitle,
  useBrief,
  usePersonalNotes,
} from "./shared";

export function Library() {
  return (
    <Routes>
      <Route index element={<ByApplication />} />
      <Route path=":appId" element={<ByApplication />} />
      <Route path=":appId/q/:questionId?" element={<QuestionsView />} />
    </Routes>
  );
}

// 小标题：归纳页上方留 40，题目详情留 48（原型 r4）
function H4({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <h4 className={cn("m-0 text-sm leading-5 font-semibold", wide ? "mt-12" : "mt-10")}>{children}</h4>;
}

// ---- 按投递归纳 ----

function ByApplication() {
  const params = useParams();
  const navigate = useNavigate();
  const { current } = useTargets();
  const [query, setQuery] = useState("");
  const apps = useQuery({
    queryKey: ["library", "apps", current],
    queryFn: () => api.applications(current),
    meta: { tables: ["applications", "tasks", "mianjing", "interviews", "targets", "settings"] },
  });
  const all = apps.data ?? [];
  const q = query.trim();
  const shown = q ? all.filter((a) => `${a.company} ${a.role}`.includes(q)) : all;
  const now = Date.now();
  const upcoming = shown.filter((a) => (a.next_interview_at ?? 0) > now);
  const rest = shown.filter((a) => !((a.next_interview_at ?? 0) > now));
  const selectedId = params.appId ? Number(params.appId) : all[0]?.application_id;
  const selected = all.find((a) => a.application_id === selectedId);

  const row = (a: ApplicationSummary) => (
    <Row
      key={a.application_id}
      selected={a.application_id === selectedId}
      onClick={() => navigate(`/library/${a.application_id}`)}
      lead={<Avatar>{a.company.slice(0, 1)}</Avatar>}
      title={a.role}
      sub={`${a.company} · ${a.collecting && a.recent_note_count === 0 ? "收集中" : `${a.recent_note_count} 篇`}`}
      meta={
        a.collecting ? (
          <LoaderCircle className="size-4 animate-spin stroke-[1.5]" aria-label="收集中" />
        ) : (a.next_interview_at ?? 0) > now ? (
          day(a.next_interview_at)
        ) : undefined
      }
    />
  );

  return (
    <ListDetail
      hasSelection={!!params.appId}
      onBack={() => navigate("/library")}
      listToolbar={<SearchBox value={query} onChange={setQuery} />}
      list={
        shown.length === 0 ? (
          <Empty>{apps.isPending ? "" : apps.isError ? message(apps.error) : "没有正式投递"}</Empty>
        ) : (
          <>
            {upcoming.length > 0 && (
              <>
                <GroupLabel count={upcoming.length}>待面试</GroupLabel>
                {upcoming.map(row)}
              </>
            )}
            {rest.length > 0 && (
              <>
                <GroupLabel count={rest.length}>已投递</GroupLabel>
                {rest.map(row)}
              </>
            )}
          </>
        )
      }
      detail={
        selected ? (
          <BriefView key={selected.application_id} app={selected} />
        ) : (
          <Empty>{apps.isPending ? "" : "未选择投递"}</Empty>
        )
      }
      detailToolbar={selected ? <BriefActions app={selected} /> : null}
    />
  );
}

function BriefActions({ app }: { app: ApplicationSummary }) {
  const navigate = useNavigate();
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string>();
  const id = app.application_id;
  return (
    <>
      {error && <span className="mr-2 truncate text-t2">{error}</span>}
      <Button
        variant="primary"
        className="no-drag"
        onClick={() => navigate(`/interviews/mock/new?application=${id}`)}
      >
        开始模拟面试
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="icon" className="no-drag" aria-label="更多" title="更多">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={app.collecting}
            onSelect={async () => {
              setError(undefined);
              try {
                await api.refresh(id);
              } catch (e) {
                setError(message(e));
              }
            }}
          >
            重新收集面经
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setImporting(true)}>导入个人面经</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setAdding(true)}>添加题目</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ImportSheet applicationId={id} open={importing} onOpenChange={setImporting} />
      <QuestionSheet applicationId={id} open={adding} onOpenChange={setAdding} />
    </>
  );
}

function BriefView({ app }: { app: ApplicationSummary }) {
  const navigate = useNavigate();
  const brief = useBrief(app.application_id);
  const [note, setNote] = useState<PersonalNote>();
  const b = brief.data;
  if (!b) return <Empty>{brief.isError ? message(brief.error) : ""}</Empty>;

  const top = [...b.questions].sort((x, y) => y.mentions - x.mentions).slice(0, 4);
  const meta = [
    b.company,
    app.next_interview_at && app.next_interview_at > Date.now() ? `面试 ${dayTime(app.next_interview_at)}` : "",
    `近 3 个月 ${b.recent_note_count} 篇面经`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div>
      <div className="grid grid-cols-[36px_1fr] items-center gap-x-3">
        <Avatar>{b.company.slice(0, 1)}</Avatar>
        <div className="min-w-0">
          <h1 className="m-0 truncate text-lg leading-6 font-semibold">{b.role}</h1>
          <div className="mt-0.5 truncate text-t2 tabular-nums">{meta}</div>
        </div>
      </div>

      {b.first_round_flow && b.first_round_flow.length > 0 && (
        <>
          <H4>一面流程</H4>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {b.first_round_flow.map((s, i) => (
              <span key={i} className="contents">
                {i > 0 && <ChevronRight className="size-4 stroke-[1.5] text-t2" />}
                <span className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-fill px-2.5">
                  {s.label}
                  {s.minutes ? <span className="font-mono text-xs leading-4 text-t2">{s.minutes}′</span> : null}
                </span>
              </span>
            ))}
          </div>
        </>
      )}

      <H4>高频问题</H4>
      {top.length === 0 ? (
        <p className="mt-3 mb-0 text-t2">{app.collecting ? "正在收集面经" : "暂无题目"}</p>
      ) : (
        <div className="-mx-3 mt-2 flex flex-col gap-0.5">
          {top.map((q) => (
            <TopQuestion key={q.id} q={q} onOpen={() => navigate(`/library/${b.application_id}/q/${q.id}`)} />
          ))}
        </div>
      )}
      {b.question_count > top.length && (
        <button
          type="button"
          className="mt-2 inline-flex items-center gap-0.5 rounded-md text-t2 outline-none hover:text-t1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
          onClick={() => navigate(`/library/${b.application_id}/q`)}
        >
          全部 {b.question_count} 道题
          <ChevronRight className="size-4 stroke-[1.5]" />
        </button>
      )}

      <PersonalSection brief={b} onOpen={setNote} />
      <RecapSection brief={b} />

      <div className="mt-8 flex items-center gap-2 text-t2">
        <Eye className="size-4 flex-none stroke-[1.5]" />
        <span>已对照投递{b.company}的简历版本；面经仅保存链接和摘要</span>
      </div>
      <NoteSheet note={note} onOpenChange={(o) => !o && setNote(undefined)} />
    </div>
  );
}

function TopQuestion({ q, onOpen }: { q: QuestionDetail; onOpen: () => void }) {
  const sub = questionSub(q);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="grid grid-cols-[1fr_auto_40px] items-center gap-3 rounded-xl px-3 py-2 text-left outline-none transition-colors duration-120 ease-ui hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
    >
      <span className="min-w-0">
        <span className="block truncate font-medium">{q.text}</span>
        {(sub || q.weak) && (
          <span className="flex items-center gap-1 truncate text-t2">
            {q.weak && <CircleAlert className="size-4 flex-none stroke-[1.5]" aria-label="答弱" />}
            <span className="truncate">{q.weak ? [sub, "模拟面试中回答含糊"].filter(Boolean).join(" · ") : sub}</span>
          </span>
        )}
      </span>
      <span className="font-mono text-xs leading-4 text-t2">{q.claims?.[0] ?? ""}</span>
      <span className="text-right font-mono text-xs leading-4 text-t2">{q.mentions}</span>
    </button>
  );
}

function PersonalSection({ brief, onOpen }: { brief: ApplicationBrief; onOpen: (n: PersonalNote) => void }) {
  const has = brief.personal_notes.length > 0;
  const notes = usePersonalNotes(brief.application_id, has);
  if (!has) return null;
  const full = new Map((notes.data ?? []).map((n) => [n.id, n]));
  return (
    <>
      <H4>个人面经</H4>
      <div className="-mx-3 mt-2 flex flex-col gap-0.5">
        {brief.personal_notes.map((n) => (
          <button
            key={n.id}
            type="button"
            onClick={() => onOpen(full.get(n.id) ?? n)}
            className="grid grid-cols-[1fr_auto] items-center gap-3 rounded-xl px-3 py-2 text-left outline-none transition-colors duration-120 ease-ui hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
          >
            <span className="truncate">{n.summary}</span>
            <span className="font-mono text-xs leading-4 text-t2">{day(n.created_at)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function RecapSection({ brief }: { brief: ApplicationBrief }) {
  const recaps = brief.recaps.filter((r) => !r.recap.skipped);
  if (recaps.length === 0) return null;
  return (
    <>
      <H4>面试速记</H4>
      <div className="mt-3 flex flex-col gap-4">
        {recaps.map((r) => (
          <div key={r.interview_id}>
            <div className="flex justify-between">
              <span className="font-medium">{r.round || "面试"}</span>
              <span className="font-mono text-xs leading-5 text-t2">{day(r.scheduled_at)}</span>
            </div>
            {r.recap.asked.length > 0 && <div className="mt-1">被问到：{r.recap.asked.join("；")}</div>}
            {r.recap.weak.length > 0 && <div className="mt-1">答得不好：{r.recap.weak.join("；")}</div>}
            {r.recap.revealed && <div className="mt-1 text-t2">{r.recap.revealed}</div>}
          </div>
        ))}
      </div>
    </>
  );
}

// ---- 题目详情 ----

function QuestionsView() {
  const params = useParams();
  const navigate = useNavigate();
  const appId = Number(params.appId);
  const brief = useBrief(appId);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const b = brief.data;
  const questions = b?.questions ?? [];
  const q = query.trim();
  const shown = q ? questions.filter((x) => x.text.includes(q)) : questions;
  const selectedId = params.questionId ? Number(params.questionId) : shown[0]?.id;
  const selected = questions.find((x) => x.id === selectedId);

  const groups = useMemo(() => {
    const order = b?.question_groups.map((g) => g.kind) ?? [];
    const kinds = [...new Set([...order, ...shown.map((x) => x.kind)])];
    return kinds
      .map((kind) => ({
        kind,
        label: b?.question_groups.find((g) => g.kind === kind)?.label ?? kindLabel[kind] ?? kind,
        items: shown.filter((x) => x.kind === kind).sort((x, y) => y.mentions - x.mentions),
      }))
      .filter((g) => g.items.length > 0);
  }, [b, shown]);

  return (
    <ListDetail
      hasSelection={!!params.questionId}
      onBack={() => navigate(`/library/${appId}/q`)}
      listToolbar={
        <>
          <Button
            variant="icon"
            className="no-drag flex-none"
            aria-label="返回"
            title="返回"
            onClick={() => navigate(`/library/${appId}`)}
          >
            <ArrowLeft />
          </Button>
          {searching ? (
            <SearchBox value={query} onChange={setQuery} />
          ) : (
            <>
              <span className="min-w-0 flex-1 truncate font-semibold">{b ? `${b.company} · ${b.role}` : ""}</span>
              <Button
                variant="icon"
                className="no-drag flex-none"
                aria-label="搜索"
                title="搜索"
                onClick={() => setSearching(true)}
              >
                <Search />
              </Button>
            </>
          )}
        </>
      }
      list={
        groups.length === 0 ? (
          <Empty>{brief.isPending ? "" : brief.isError ? message(brief.error) : "暂无题目"}</Empty>
        ) : (
          groups.map((g) => (
            <div key={g.kind}>
              <GroupLabel count={g.items.length}>{g.label}</GroupLabel>
              {g.items.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  aria-selected={x.id === selectedId}
                  onClick={() => navigate(`/library/${appId}/q/${x.id}`)}
                  className={cn(
                    "grid w-full grid-cols-[1fr_auto] items-center gap-3 rounded-lg px-3 py-2 text-left outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
                    x.id === selectedId ? "bg-sel" : "hover:bg-hover",
                  )}
                >
                  <span className="truncate">{x.text}</span>
                  <span className="font-mono text-xs leading-4 text-t2">{x.mentions}</span>
                </button>
              ))}
            </div>
          ))
        )
      }
      detail={
        selected ? (
          <QuestionView key={selected.id} q={selected} applicationId={appId} />
        ) : (
          <Empty>{brief.isPending ? "" : "未选择题目"}</Empty>
        )
      }
      detailToolbar={
        selected ? (
          <QuestionActions q={selected} applicationId={appId} onDeleted={() => navigate(`/library/${appId}/q`)} />
        ) : null
      }
    />
  );
}

function QuestionActions({
  q,
  applicationId,
  onDeleted,
}: {
  q: QuestionDetail;
  applicationId: number;
  onDeleted: () => void;
}) {
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  return (
    <>
      <Button
        variant="primary"
        className="no-drag"
        onClick={() => navigate(`/interviews/mock/new?application=${applicationId}&question=${q.id}`)}
      >
        练习此题
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="icon" className="no-drag" aria-label="更多" title="更多">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setEditing(true)}>编辑题目</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <QuestionSheet open={editing} onOpenChange={setEditing} question={q} onDeleted={onDeleted} />
    </>
  );
}

function QuestionView({ q, applicationId }: { q: QuestionDetail; applicationId: number }) {
  const navigate = useNavigate();
  const [note, setNote] = useState<PersonalNote>();
  const [error, setError] = useState<string>();
  const hasPersonal = q.source_details.some((s) => s.origin === "personal");
  const notes = usePersonalNotes(applicationId, hasPersonal);
  const meta = [
    q.mentioned_notes > 0 ? `${q.mentioned_notes} 篇面经提及` : kindLabel[q.kind],
    q.latest_source_at ? `最近 ${day(q.latest_source_at)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div>
      <h1 className="m-0 text-lg leading-6 font-semibold">{q.text}</h1>
      <div className="mt-1 text-t2 tabular-nums">{meta}</div>
      {q.weak && q.weak_reason && (
        <div className="mt-3 flex items-center gap-1 text-t2">
          <CircleAlert className="size-4 flex-none stroke-[1.5]" />
          <span>{q.weak_reason}</span>
        </div>
      )}

      {q.claim_details.length > 0 && (
        <>
          <H4 wide>相关经历</H4>
          <div className="-mx-3 mt-3 flex flex-col gap-1">
            {q.claim_details.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => navigate(`/profile/experience/${c.experience_id}`)}
                className="grid grid-cols-[36px_1fr_auto] items-center gap-x-3 rounded-xl px-3 py-2 text-left outline-none transition-colors duration-120 ease-ui hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
              >
                <Avatar>{(c.experience_org || c.experience_title).slice(0, 1)}</Avatar>
                <span className="min-w-0">
                  <span className="block truncate font-medium">{c.title}</span>
                  <span className="block truncate text-t2">
                    {[c.experience_org || c.experience_title, experienceKindLabel[c.experience_kind], `用于 ${c.resume_uses} 份简历`]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className="font-mono text-xs leading-4 text-t2">{c.code}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {q.answer && (
        <>
          <H4 wide>答案</H4>
          <p className="mt-3 mb-0 leading-6 whitespace-pre-wrap">{q.answer}</p>
        </>
      )}

      {q.source_details.length > 0 && (
        <>
          <H4 wide>出处</H4>
          <div className="-mx-3 mt-3 flex flex-col gap-1">
            {q.source_details.map((s, i) => {
              const personal = s.origin === "personal" && !!s.note_id;
              const clickable = !!s.url || !!personal;
              return (
                <button
                  key={i}
                  type="button"
                  disabled={!clickable}
                  onClick={async () => {
                    setError(undefined);
                    if (personal) {
                      const n = notes.data?.find((x) => x.id === s.note_id);
                      setNote(n ?? { id: s.note_id ?? 0, summary: s.summary ?? "", created_at: s.at ?? 0 });
                      return;
                    }
                    try {
                      await openSource(s);
                    } catch (e) {
                      setError(message(e));
                    }
                  }}
                  className="grid grid-cols-[1fr_auto_24px] items-center gap-x-3 rounded-xl px-3 py-2 text-left outline-none transition-colors duration-120 ease-ui enabled:hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{sourceTitle(s)}</span>
                    {s.summary && <span className="block truncate text-t2">{s.summary}</span>}
                  </span>
                  <span className="font-mono text-xs leading-4 text-t2">{day(s.at)}</span>
                  <span className="grid place-items-center text-t2">
                    {s.url ? (
                      <ArrowUpRight className="size-4 stroke-[1.5]" />
                    ) : (
                      personal && <ChevronRight className="size-4 stroke-[1.5]" />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          {error && <p className="mt-2 mb-0 text-seal">{error}</p>}
        </>
      )}
      <NoteSheet note={note} onOpenChange={(o) => !o && setNote(undefined)} />
    </div>
  );
}
