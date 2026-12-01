// 待处理 · 进度识别卡片（PRG-03～13，原型 r8/inbox-invite）：邮件、聊天或截图里识别出的面试邀请、测评、拒信、Offer。
// 原话只在本机显示；「修改」改归属的投递、轮次、时间和日程，改完先预览新状态和冲突再确认。
// 另有 30 天未回复卡片（progress.stale）：确认后投递记为「已结束」。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { DateField, TimeField } from "@/components/date-picker";
import { Title } from "@/components/layout";
import { QuoteCard } from "@/components/quote-card";
import { Sheet } from "@/components/sheet";
import { Switch } from "@/components/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  Agenda as agendaApi,
  Applications,
  Inbox as InboxApi,
  type SignalCard as Signal,
  type SignalEdits,
} from "@/mygo";
import { dateInput, fromInputs, reminders, remindLabel } from "@/pages/agenda/Agenda";
import { hm } from "@/pages/agenda/calendar";
import { applicationStatusLabel } from "@/pages/jobs/api";
import { message } from "@/pages/profile/catalog";
import type { CardViewProps } from "./registry";

const kindTitle: Record<string, string> = {
  interview: "面试邀请",
  assessment: "笔试测评",
  rejection: "拒信",
  intent: "录用意向",
  offer: "录用通知",
  positive: "招聘方回复",
  contact_request: "索要联系方式",
  resume_sent: "简历已发送",
  other: "招聘方回复",
};

const rejectLabel: Record<string, string> = {
  interview: "不是面试",
  assessment: "不是测评",
  rejection: "不是拒信",
  intent: "不是录用意向",
  offer: "不是录用通知",
};

const channelName = (kind: string) => (kind === "email" ? "邮件" : kind === "chat" ? "BOSS 聊天" : "截图");
const quoteName = (kind: string) => (kind === "email" ? "邮件原文" : kind === "chat" ? "聊天原文" : "截图文字");

const weekdayNames = ["日", "一", "二", "三", "四", "五", "六"];
const pad = (n: number) => String(n).padStart(2, "0");

function when(ms: number) {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString() ? hm(ms) : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm(ms)}`;
}

// 「12-03 周四 14:00–15:00」
function slot(starts: number, ends?: number) {
  const d = new Date(starts);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} 周${weekdayNames[d.getDay()]} ${hm(starts)}${ends && ends > starts ? `–${hm(ends)}` : ""}`;
}

const NEW = "new";

function Head({ initial, title, meta }: { initial: string; title: string; meta: string }) {
  return (
    <div className="flex items-center gap-4">
      <span className="grid size-12 flex-none place-items-center rounded-xl bg-fill text-lg font-semibold text-t2">
        {initial}
      </span>
      <Title meta={meta}>{title}</Title>
    </div>
  );
}

function Fields({ children }: { children: ReactNode }) {
  return <div className="mt-8 grid grid-cols-[96px_minmax(0,1fr)] items-baseline gap-4">{children}</div>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span className="text-t2">{label}</span>
      <div className="min-w-0">{children}</div>
    </>
  );
}

function StatusChange({ from, to }: { from?: string; to?: string }) {
  if (!to || from === to) return <span>{applicationStatusLabel(from ?? to ?? "")}</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      {from ? applicationStatusLabel(from) : ""}
      {from && <ArrowRight className="size-4 stroke-[1.5] text-t2" />}
      {applicationStatusLabel(to)}
    </span>
  );
}

export function SignalCard({ card, busy, error, decide }: CardViewProps) {
  const navigate = useNavigate();
  const payload = (card.items[0]?.payload ?? {}) as Signal;
  const pending = card.status === "pending";
  const base = useMemo(() => ({ ...payload, ...(payload.edits ?? {}) }), [payload]);

  const [editing, setEditing] = useState(false);
  const [appID, setAppID] = useState<number | undefined>(payload.application_id ?? undefined);
  const [round, setRound] = useState(base.round ?? "");
  const [format, setFormat] = useState(base.format ?? "");
  const startsAt = base.starts_at;
  const endsAt = base.ends_at ?? base.agenda_ends_at;
  const [date, setDate] = useState(startsAt ? dateInput(startsAt) : "");
  const [from, setFrom] = useState(startsAt ? hm(startsAt) : "");
  const [to, setTo] = useState(endsAt ? hm(endsAt) : "");
  const [addAgenda, setAddAgenda] = useState(base.add_to_agenda);
  const [remind, setRemind] = useState(base.remind_before_s ?? 3600);
  const [backfill, setBackfill] = useState(false);

  // 只把真的改了的字段放进 edits
  const edits = useMemo(() => {
    const e: SignalEdits = {};
    if (round.trim() !== (base.round ?? "")) e.round = round.trim();
    if (format.trim() !== (base.format ?? "")) e.format = format.trim();
    if (startsAt && date) {
      // 日期或时刻动了就把开始和结束一起带上
      const s = fromInputs(date, from);
      const end = to ? fromInputs(date, to) : undefined;
      if (!Number.isNaN(s) && (s !== startsAt || (end !== undefined && end !== endsAt))) {
        e.starts_at = s;
        if (end !== undefined && !Number.isNaN(end)) e.ends_at = end;
      }
    }
    if (addAgenda !== base.add_to_agenda) e.add_to_agenda = addAgenda;
    if (remind !== (base.remind_before_s ?? 3600)) e.remind_before_s = remind;
    return e;
  }, [round, format, date, from, to, addAgenda, remind, base, startsAt, endsAt]);
  const edited = Object.keys(edits).length > 0;
  const reassigned = appID !== undefined && appID !== payload.application_id;

  const preview = useQuery({
    queryKey: ["signal-preview", card.id, appID, edits],
    queryFn: () => agendaApi.previewSignal(card.id, appID!, edited ? edits : null),
    enabled: pending && appID !== undefined && (edited || reassigned),
    meta: { tables: ["agenda_items", "applications"] },
  });
  const shown: Signal = preview.data ?? payload;

  const candidates = payload.candidates ?? [];
  const chosen = candidates.find((c) => c.application_id === appID);
  const company = chosen?.company ?? payload.company ?? "";
  const role = chosen?.role ?? payload.role ?? "";

  const confirm = () =>
    decide(() =>
      InboxApi.approve(card.id, {
        updated_at: card.updated_at,
        edits:
          edited || reassigned
            ? [{ index: 0, payload: { ...payload, application_id: appID, ...(edited ? { edits } : {}) } }]
            : [],
      }),
    );

  const timeSlot = shown.starts_at ? slot(shown.starts_at, shown.ends_at ?? shown.agenda_ends_at) : "";
  const conflicts = shown.conflicts ?? [];
  const showAgenda = !!(payload.starts_at || payload.deadline);
  const needApp = appID === undefined;

  return (
    <div>
      <Head
        initial={(company || "?").slice(0, 1)}
        title={kindTitle[payload.kind] ?? card.title}
        meta={[company, role, `来自${channelName(payload.source?.kind ?? "")}`, when(card.created_at)].filter(Boolean).join(" · ")}
      />
      {payload.quote && (
        <div className="mt-8">
          <QuoteCard source={quoteName(payload.source?.kind ?? "")} time="只在本机">
            {payload.quote}
          </QuoteCard>
        </div>
      )}
      <Fields>
        {(editing || needApp) && pending && (
          <Field label="投递">
            <Select
              value={appID !== undefined ? String(appID) : undefined}
              onValueChange={(v) => (v === NEW ? setBackfill(true) : setAppID(Number(v)))}
            >
              <SelectTrigger className="w-full max-w-80 text-sm" aria-label="投递">
                <SelectValue placeholder="选择投递" />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((c) => (
                  <SelectItem key={c.application_id} value={String(c.application_id)}>
                    {`${c.company} · ${c.role} · ${applicationStatusLabel(c.status)}`}
                  </SelectItem>
                ))}
                <SelectItem value={NEW}>补录投递</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        )}
        {editing ? (
          <>
            {payload.kind === "interview" && (
              <Field label="轮次">
                <Input className="max-w-80" aria-label="轮次" value={round} onChange={(e) => setRound(e.target.value)} />
              </Field>
            )}
            {startsAt && (
              <Field label="时间">
                <span className="flex flex-wrap items-center gap-2">
                  <DateField className="w-44" aria-label="日期" value={date} onChange={setDate} />
                  <TimeField aria-label="开始" value={from} onChange={setFrom} />
                  <span className="text-t2">–</span>
                  <TimeField aria-label="结束" value={to} onChange={setTo} />
                </span>
              </Field>
            )}
            {(payload.kind === "interview" || payload.format) && (
              <Field label="方式">
                <Input className="max-w-80" aria-label="方式" value={format} onChange={(e) => setFormat(e.target.value)} />
              </Field>
            )}
          </>
        ) : (
          <>
            {shown.round && <Field label="轮次">{shown.round}</Field>}
            {timeSlot && (
              <Field label="时间">
                <span className="tabular-nums">{timeSlot}</span>
              </Field>
            )}
            {shown.deadline && (
              <Field label="截止">
                <span className="tabular-nums">{slot(shown.deadline)}</span>
              </Field>
            )}
            {(shown.format || shown.link_note) && (
              <Field label="方式">
                {shown.format}
                {shown.link_note && <span className="mt-1 block text-t2">{shown.link_note}</span>}
              </Field>
            )}
          </>
        )}
        {shown.place && <Field label="地点">{shown.place}</Field>}
        {shown.url && (
          <Field label="链接">
            <span className="block truncate font-mono text-[13px] select-text">{shown.url}</span>
          </Field>
        )}
        {(shown.to_status || shown.from_status) && (
          <Field label="状态">
            <StatusChange from={shown.from_status} to={shown.to_status} />
          </Field>
        )}
        {showAgenda &&
          (editing ? (
            <Field label="日程">
              <span className="flex flex-wrap items-center gap-3">
                <Switch label="加入日程" checked={addAgenda} onChange={setAddAgenda} />
                {addAgenda && (
                  <Select value={String(remind)} onValueChange={(v) => setRemind(Number(v))}>
                    <SelectTrigger className="w-36" aria-label="提醒">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {reminders.map((r) => (
                        <SelectItem key={r.value} value={String(r.value)}>
                          {r.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </span>
            </Field>
          ) : (
            <Field label="日程">
              {shown.add_to_agenda
                ? `加入日程，${(shown.remind_before_s ?? 0) > 0 ? `${remindLabel(shown.remind_before_s!)}提醒` : "不提醒"}`
                : "不加入日程"}
            </Field>
          ))}
        {showAgenda && shown.add_to_agenda && (
          <Field label="冲突">
            {conflicts.length === 0 ? (
              "无"
            ) : (
              <span className="flex flex-col gap-1">
                {conflicts.map((c) => (
                  <span key={c.id} className="inline-flex items-center gap-2">
                    <span className="size-1.5 flex-none rounded-full bg-seal" aria-label="要你决定" />
                    <span className="truncate">{c.title}</span>
                    <span className="flex-none text-t2 tabular-nums">{slot(c.starts_at, c.ends_at)}</span>
                  </span>
                ))}
              </span>
            )}
          </Field>
        )}
        {!shown.reply_allowed && shown.reply_hint && <Field label="回复">{shown.reply_hint}</Field>}
      </Fields>
      {pending ? (
        <div className="mt-8 flex gap-2">
          {payload.requires_manual && payload.application_id ? (
            <Button variant="primary" onClick={() => navigate(`/applications/${payload.application_id}`)}>
              打开投递
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || needApp || preview.isFetching} onClick={() => void confirm()}>
              确认
            </Button>
          )}
          {!payload.requires_manual && (
            <Button disabled={busy} aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
              {editing ? "完成修改" : "修改"}
            </Button>
          )}
          <Button variant="text" disabled={busy} onClick={() => void decide(() => InboxApi.reject(card.id))}>
            {rejectLabel[payload.kind] ?? "忽略"}
          </Button>
        </div>
      ) : (
        <p className="mt-8 mb-0 text-t2">{card.items[0]?.result?.message ?? (card.status === "rejected" ? "已驳回" : "已处理")}</p>
      )}
      {(error || preview.error) && <p className="mt-3 mb-0 text-seal">{error ?? message(preview.error)}</p>}
      <BackfillSheet
        open={backfill}
        onOpenChange={setBackfill}
        proposalID={card.id}
        company={payload.company ?? ""}
        role={payload.role ?? ""}
        onAdded={setAppID}
      />
    </div>
  );
}

// 补录投递：识别出的公司和岗位对不上已有投递时先建一份草稿，再归到这张卡片
function BackfillSheet({
  open,
  onOpenChange,
  proposalID,
  company: initialCompany,
  role: initialRole,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  proposalID: number;
  company: string;
  role: string;
  onAdded: (applicationID: number) => void;
}) {
  const client = useQueryClient();
  const [company, setCompany] = useState(initialCompany);
  const [role, setRole] = useState(initialRole);
  const [jd, setJD] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    setCompany(initialCompany);
    setRole(initialRole);
    setJD("");
    setError(undefined);
  }, [open, initialCompany, initialRole]);

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const app = await agendaApi.addForCard(proposalID, { company: company.trim(), role: role.trim(), jd: jd.trim() || undefined });
      await client.invalidateQueries({ queryKey: ["applications"] });
      onAdded(app.id);
      onOpenChange(false);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const field = "h-8 w-full min-w-0 rounded-lg bg-fill px-2.5 outline-none focus-visible:outline-2 focus-visible:outline-t1";
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="补录投递"
      actions={
        <>
          <Button variant="text" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" disabled={busy || !company.trim() || !role.trim()} onClick={() => void submit()}>
            {busy ? "补录中" : "补录"}
          </Button>
        </>
      }
    >
      <div className="mt-6 grid grid-cols-[56px_1fr] items-start gap-x-3 gap-y-4">
        <span className="leading-8 text-t2">公司</span>
        <input aria-label="公司" value={company} onChange={(e) => setCompany(e.target.value)} className={field} />
        <span className="leading-8 text-t2">岗位</span>
        <input aria-label="岗位" value={role} onChange={(e) => setRole(e.target.value)} className={field} />
        <span className="leading-8 text-t2">JD</span>
        <textarea
          aria-label="JD"
          rows={5}
          value={jd}
          onChange={(e) => setJD(e.target.value)}
          className={cn(field, "h-28 resize-none py-1.5 leading-5")}
        />
        {error && <span className="col-start-2 text-seal">{error}</span>}
      </div>
    </Sheet>
  );
}

type StalePayload = {
  application_id: number;
  applied_at: number;
  from_status: string;
  to_status: string;
};

// 投递 30 天没有任何回复：确认后记为「已结束」（确认时后端会再查一遍，期间有了回复就不改）
export function StaleCard({ card, busy, error, decide }: CardViewProps) {
  const navigate = useNavigate();
  const payload = (card.items[0]?.payload ?? {}) as StalePayload;
  const pending = card.status === "pending";
  const apps = useQuery({
    queryKey: ["applications"],
    queryFn: () => Applications.list(),
    meta: { tables: ["applications", "jobs"] },
  });
  const app = apps.data?.find((a) => a.id === payload.application_id);
  const d = payload.applied_at ? new Date(payload.applied_at) : undefined;

  return (
    <div>
      <Title meta={`系统 · ${when(card.created_at)}`}>{card.title}</Title>
      <Fields>
        {app && (
          <Field label="投递">
            <button
              type="button"
              className="rounded text-left outline-none focus-visible:outline-2 focus-visible:outline-t1"
              onClick={() => navigate(`/applications/${app.id}`)}
            >
              {`${app.company} · ${app.title}`}
            </button>
          </Field>
        )}
        {d && (
          <Field label="投递日期">
            <span className="tabular-nums">{`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`}</span>
          </Field>
        )}
        <Field label="状态">
          <StatusChange from={payload.from_status} to={payload.to_status} />
        </Field>
      </Fields>
      {pending ? (
        <div className="mt-8 flex gap-2">
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void decide(() => InboxApi.approve(card.id, { updated_at: card.updated_at, edits: [] }))}
          >
            标记为已结束
          </Button>
          <Button variant="text" disabled={busy} onClick={() => void decide(() => InboxApi.reject(card.id))}>
            保持原状态
          </Button>
        </div>
      ) : (
        <p className="mt-8 mb-0 text-t2">{card.items[0]?.result?.message ?? (card.status === "rejected" ? "已保持原状态" : "已处理")}</p>
      )}
      {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
    </div>
  );
}
