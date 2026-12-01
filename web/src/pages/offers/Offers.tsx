// Offer 对比（PRG-20、21，原型 r7/offer、r7/offer-intern、r7/offer-accept）：按求职类型三套维度；
// 每个数字点开看来源，可改；各行最优的加粗；最近的答复截止标朱红点。「接受」起草收尾，确认后才改状态。
// 地址参数：type=campus|intern|social、target=方向（0 为该类型全部方向）、plan=收尾编号（从待处理跳来看结果）。
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Avatar, Empty, Page } from "@/components/layout";
import { QuoteCard } from "@/components/quote-card";
import { Segmented } from "@/components/segmented";
import { Sheet } from "@/components/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  type ComparisonCell,
  type ComparisonRow,
  Inbox,
  type Offer,
  Offers as OffersApi,
  type OffersField,
  type OffersSource,
  type Proposal,
} from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { useTargets } from "@/pages/profile/Target";
import { CloseoutBody, CloseoutResults, CloseoutScope, useCloseoutDraft } from "./closeout";
import { md, mdhm } from "./format";

type JobType = "campus" | "intern" | "social";
const jobTypes: JobType[] = ["campus", "intern", "social"];
const typeLabel: Record<JobType, string> = { campus: "校招", intern: "实习", social: "社招" };
const pageTitle: Record<JobType, string> = { campus: "Offer 对比", intern: "实习 Offer 对比", social: "社招 Offer 对比" };

// 行分组：没列到的行归进「条件」
const groups: Record<JobType, { title: string; keys: string[] }[]> = {
  campus: [
    { title: "薪酬", keys: ["monthly_pay", "signing_bonus", "first_year_total", "housing_fund", "housing_allowance"] },
    { title: "条件", keys: ["city", "residency", "probation", "penalty"] },
    { title: "匹配与期限", keys: ["target_match", "deadline"] },
  ],
  intern: [
    { title: "收入", keys: ["daily_pay", "days_per_week", "monthly_income", "allowance"] },
    { title: "条件", keys: ["city", "min_duration", "start_date"] },
    { title: "转正", keys: ["conversion_rate", "conversion_defense"] },
    { title: "匹配与期限", keys: ["target_match", "deadline"] },
  ],
  social: [
    {
      title: "薪酬",
      keys: ["monthly_pay", "annual_bonus", "signing_bonus", "first_year_total", "housing_fund", "social_insurance_base"],
    },
    { title: "股权", keys: ["equity", "vesting"] },
    { title: "条件", keys: ["level", "probation", "noncompete", "city"] },
    { title: "匹配与期限", keys: ["target_match", "deadline"] },
  ],
};

// 算出来的、打分来的不能直接改
const readOnly = new Set(["target_match", "first_year_total", "monthly_income"]);

const sourceLabel: Record<string, string> = {
  email: "邮件",
  chat: "BOSS 聊天",
  assistant: "助手对话",
  manual: "你填的",
  job_score: "简历打分",
};

const tables = ["offers", "applications", "job_scores"];

function shown(key: string, v?: OffersField) {
  if (!v) return undefined;
  if (key === "first_year_total" && v.number !== undefined)
    return `${v.estimate ? "约 " : ""}${(v.number / 10_000).toFixed(1)} 万`;
  if (key === "monthly_income" && v.number !== undefined) return `约 ${Math.round(v.number).toLocaleString("en-US")}`;
  if ((key === "deadline" || key === "start_date") && v.at) return md(v.at);
  if (key === "target_match" && v.number !== undefined) return String(v.number);
  return v.text;
}

export function Offers() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { targets, current } = useTargets();
  const target = Number(params.get("target") ?? 0);
  const all = useQueries({
    queries: jobTypes.map((t) => ({
      queryKey: ["offers", "compare", t, target],
      queryFn: () => OffersApi.compare(t, target),
      meta: { tables },
    })),
  });
  const available = jobTypes.filter((_, i) => (all[i]?.data?.columns.length ?? 0) > 0);
  const currentType = (targets.find((t) => t.id === current)?.job_type ?? "campus") as JobType;
  const asked = params.get("type") as JobType | null;
  const type: JobType =
    asked && jobTypes.includes(asked)
      ? asked
      : available.includes(currentType)
        ? currentType
        : (available[0] ?? currentType);
  const query = all[jobTypes.indexOf(type)];
  const data = query?.data;
  const plan = Number(params.get("plan") ?? 0);
  const [accepting, setAccepting] = useState<{ plan: number; offer?: Offer }>();
  const sheet = accepting ?? (plan > 0 ? { plan } : undefined);

  const set = (key: string, value?: string) =>
    setParams(
      (p) => {
        if (value === undefined) p.delete(key);
        else p.set(key, value);
        return p;
      },
      { replace: true },
    );

  return (
    <Page
      toolbar={
        <>
          <Button variant="icon" className="no-drag" aria-label="返回" onClick={() => navigate(-1)}>
            <ArrowLeft />
          </Button>
          <span className="font-semibold">{pageTitle[type]}</span>
          <span className="flex-1" />
          {available.length > 1 && (
            <Segmented
              className="no-drag"
              value={type}
              options={available.map((t) => ({ value: t, label: typeLabel[t] }))}
              onChange={(t) => set("type", t)}
            />
          )}
        </>
      }
    >
      {!data ? (
        <Empty>{query?.error ? message(query.error) : null}</Empty>
      ) : data.columns.length === 0 ? (
        <Empty>没有 Offer</Empty>
      ) : (
        <Table type={type} columns={data.columns} rows={data.rows} onAccept={(offer, p) => setAccepting({ plan: p, offer })} />
      )}
      {sheet && (
        <AcceptSheet
          plan={sheet.plan}
          offer={sheet.offer}
          onClose={() => {
            setAccepting(undefined);
            set("plan");
          }}
        />
      )}
    </Page>
  );
}

function Table({
  type,
  columns,
  rows,
  onAccept,
}: {
  type: JobType;
  columns: Offer[];
  rows: ComparisonRow[];
  onAccept: (offer: Offer, plan: number) => void;
}) {
  const used = new Set(groups[type].flatMap((g) => g.keys));
  const sections = groups[type].map((g) => ({
    title: g.title,
    rows: [
      ...g.keys.flatMap((k) => rows.filter((r) => r.key === k)),
      ...(g.title === "条件" ? rows.filter((r) => !used.has(r.key)) : []),
    ],
  }));
  return (
    <div
      className="grid gap-x-6 px-12 pt-2 pb-12 tabular-nums"
      style={{ gridTemplateColumns: `152px repeat(${columns.length}, minmax(0, 1fr))` }}
    >
      <span />
      {columns.map((o) => (
        <span key={o.id} className="flex h-14 min-w-0 items-center gap-3">
          <Avatar>{o.company.slice(0, 1)}</Avatar>
          <span className="min-w-0">
            <span className="block truncate font-semibold">{o.company}</span>
            <span className="block truncate text-t2">
              {[o.kind === "intent" ? "意向" : "", o.title, o.fields.city?.text ?? ""].filter(Boolean).join(" · ")}
            </span>
          </span>
        </span>
      ))}
      {sections.map((s) =>
        s.rows.length === 0 ? null : (
          <Section key={s.title} title={s.title} rows={s.rows} columns={columns} />
        ),
      )}
      <span />
      {columns.map((o) => (
        <span key={o.id} className="pt-6">
          <AcceptButton offer={o} onAccept={onAccept} />
        </span>
      ))}
    </div>
  );
}

function Section({ title, rows, columns }: { title: string; rows: ComparisonRow[]; columns: Offer[] }) {
  return (
    <>
      <span className="col-span-full pt-6 pb-1 text-xs leading-4 font-semibold text-t2">{title}</span>
      {rows.map((row) => (
        <Line key={row.key} row={row} columns={columns} />
      ))}
    </>
  );
}

function Line({ row, columns }: { row: ComparisonRow; columns: Offer[] }) {
  return (
    <>
      <span className="flex h-9 items-center text-t2">{row.label}</span>
      {columns.map((o) => {
        const cell = row.cells.find((c) => c.offer_id === o.id) ?? { offer_id: o.id };
        return <Cell key={o.id} offer={o} row={row} cell={cell} />;
      })}
    </>
  );
}

function Cell({ offer, row, cell }: { offer: Offer; row: ComparisonRow; cell: ComparisonCell }) {
  const [open, setOpen] = useState(false);
  const text = shown(row.key, cell.value);
  const editable = !readOnly.has(row.key);
  const content = (
    <>
      <span className="truncate">{text ?? "—"}</span>
      {cell.nearest_deadline && <i className="size-2 flex-none rounded-full bg-seal" aria-label="最近的答复截止" />}
    </>
  );
  if (!cell.value && !editable) return <span className="flex h-9 items-center">{content}</span>;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`${offer.company} ${row.label}`}
          className={cn(
            "-mx-2 flex h-9 min-w-0 items-center gap-2 rounded-md px-2 text-left outline-none transition-colors duration-120 ease-ui hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
            cell.best && "font-semibold",
            open && "bg-sel",
          )}
        >
          {content}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={16}
          className="z-50 w-80 rounded-xl bg-raised p-4 text-t1 shadow-[0_16px_40px_var(--shade),0_0_0_var(--hair)_var(--edge)] outline-none"
        >
          <FieldDetail offer={offer} row={row} value={cell.value} editable={editable} onDone={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// 点开一个数：原文、怎么算的、出处（原话块），能改的下面一个「修改」
function FieldDetail({
  offer,
  row,
  value,
  editable,
  onDone,
}: {
  offer: Offer;
  row: ComparisonRow;
  value?: OffersField;
  editable: boolean;
  onDone: () => void;
}) {
  const [editing, setEditing] = useState(!value);
  return (
    <div>
      <div className="text-xs leading-4 font-semibold text-t2">
        {offer.company} · {row.label}
      </div>
      {value && (
        <>
          <div className="mt-1 font-semibold">{value.text}</div>
          {value.calculation && <div className="mt-1 text-t2">{value.calculation}</div>}
          <div className="mt-3 flex flex-col gap-2">
            {value.sources.map((s, i) => (
              <Source key={i} source={s} value={value} />
            ))}
          </div>
        </>
      )}
      {editable &&
        (editing ? (
          <EditForm offer={offer} row={row} onDone={onDone} />
        ) : (
          <Button variant="text" size="sm" className="mt-2 -ml-2" onClick={() => setEditing(true)}>
            修改
          </Button>
        ))}
    </div>
  );
}

function Source({ source, value }: { source: OffersSource; value: OffersField }) {
  const text = source.excerpt ?? source.quote ?? value.text;
  return (
    <QuoteCard source={sourceLabel[source.kind] ?? source.kind} time={value.observed_at ? mdhm(value.observed_at) : ""}>
      {text}
    </QuoteCard>
  );
}

// 「月薪 × 月数」那一行两个字段分开改；答复截止要写到日期和时刻（如 12-22 18:00）
function EditForm({ offer, row, onDone }: { offer: Offer; row: ComparisonRow; onDone: () => void }) {
  const client = useQueryClient();
  const keys = row.key === "monthly_pay" ? ["monthly_pay", "salary_months"] : [row.key];
  const labels: Record<string, string> = { monthly_pay: "月薪", salary_months: "发薪月数" };
  const [values, setValues] = useState(() => Object.fromEntries(keys.map((k) => [k, offer.fields[k]?.text ?? ""])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      for (const k of keys) {
        if (values[k] !== (offer.fields[k]?.text ?? "")) await OffersApi.editField(offer.id, k, values[k] ?? "");
      }
      await client.invalidateQueries({ queryKey: ["offers"] });
      onDone();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="mt-3 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      {keys.map((k, i) => (
        <label key={k} className={cn("grid items-center gap-3", keys.length > 1 && "grid-cols-[64px_1fr]")}>
          {keys.length > 1 && <span className="text-t2">{labels[k]}</span>}
          <Input
            autoFocus={i === 0}
            aria-label={labels[k] ?? row.label}
            value={values[k] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))}
          />
        </label>
      ))}
      <div className="mt-1 flex justify-end gap-2">
        <Button type="button" variant="text" size="sm" onClick={onDone}>
          取消
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          {busy ? "保存中" : "保存"}
        </Button>
      </div>
      {error && <p className="m-0 text-seal">{error}</p>}
    </form>
  );
}

function AcceptButton({ offer, onAccept }: { offer: Offer; onAccept: (offer: Offer, plan: number) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (offer.decision === "accepted") return <span className="text-t2">已接受</span>;
  if (offer.decision === "declined") return <span className="text-t2">已婉拒</span>;
  if (offer.kind !== "offer" || offer.decision !== "pending") return null;
  return (
    <>
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(undefined);
          try {
            onAccept(offer, await OffersApi.prepareCloseout(offer.id));
          } catch (e) {
            setError(message(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        接受
      </Button>
      {error && <p className="mt-2 mb-0 text-seal">{error}</p>}
    </>
  );
}

// 接受的弹出表单：等起草完成出卡片 → 勾选、改文案、确认 → 看每条的结果
function AcceptSheet({ plan, offer, onClose }: { plan: number; offer?: Offer; onClose: () => void }) {
  const cardID = useQuery({
    queryKey: ["closeout", "card", plan],
    queryFn: () => OffersApi.closeoutCard(plan),
    meta: { tables: ["proposals", "tasks"] },
    refetchInterval: (q) => (q.state.data ? false : 1000),
  });
  const id = cardID.data ?? 0;
  const card = useQuery({
    queryKey: ["closeout", "proposal", id],
    queryFn: () => Inbox.get(id),
    enabled: id > 0,
    meta: { tables: ["proposals"] },
  });
  const title = card.data?.title ?? (offer ? `接受${offer.company} · ${offer.title}` : "接受 Offer");
  const error = cardID.error ?? card.error;

  if (!card.data)
    return (
      <Sheet
        open
        onOpenChange={(o) => !o && onClose()}
        title={title}
        actions={
          <>
            <Button variant="text" onClick={onClose}>
              取消
            </Button>
            <Button variant="primary" disabled>
              起草中
            </Button>
          </>
        }
      >
        {error && <p className="mt-4 mb-0 text-seal">{message(error)}</p>}
      </Sheet>
    );
  return card.data.status === "pending" ? (
    <PendingSheet key={card.data.updated_at} card={card.data} onClose={onClose} />
  ) : (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={card.data.title}
      actions={
        <Button variant="primary" onClick={onClose}>
          完成
        </Button>
      }
    >
      <CloseoutScope card={card.data} />
      <CloseoutResults card={card.data} />
    </Sheet>
  );
}

function PendingSheet({ card, onClose }: { card: Proposal; onClose: () => void }) {
  const client = useQueryClient();
  const draft = useCloseoutDraft(card);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (fn: () => Promise<unknown>, close: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["closeout"] });
      await client.invalidateQueries({ queryKey: ["proposals"] });
      if (close) onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={card.title}
      actions={
        <>
          <Button variant="text" disabled={busy} onClick={() => run(() => Inbox.reject(card.id), true)}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => run(() => Inbox.approve(card.id, { updated_at: card.updated_at, edits: draft.edits() }), false)}
          >
            {busy ? "处理中" : "确认接受"}
          </Button>
        </>
      }
    >
      <CloseoutScope card={card} />
      <CloseoutBody card={card} draft={draft} />
      {error && <p className="mt-4 mb-0 text-seal">{error}</p>}
    </Sheet>
  );
}
