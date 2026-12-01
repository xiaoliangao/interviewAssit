// 「待处理」（SHELL-03）：确认卡片按时间列出（系统卡片在最前），每张能同意、修改或拒绝；
// 处理结果由后端作为事件写回出这张卡片的对话。数据来自 Inbox（internal/core/proposals）。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  Inbox as InboxIcon,
  MessageCircle,
  Workflow,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import {
  Avatar,
  Empty,
  ListDetail,
  Row,
  SearchBox,
  Title,
} from "@/components/layout";
import { OptionButtons } from "@/components/option-buttons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { inboxCards, inboxRowSubs } from "@/pages/inbox/registry";
import {
  Browser,
  Inbox as InboxApi,
  type Item,
  type ItemEdit,
  type Proposal,
} from "@/mygo";

// 几个选项里只能选一个的卡片：每条是一个按钮（第一个是主要按钮），没有「拒绝」
// （记忆冲突：保留原来的 / 换成新的；提交结果不明：确认已发出 / 确认没发出）
const exclusiveKinds = new Set(["memory.conflict", "outward.unknown"]);

// 平台暂停的卡片（OUT-10、BRW-16，原型 r5-blocked）：列出被暂停的任务，主要按钮是打开浏览器窗口自己处理，
// 处理完点卡片上唯一的选项（「已完成验证」「已处理，恢复」）恢复这个平台。不做任何绕过。
const platformKinds = new Set(["platform.blocked", "platform.structure"]);
type PausedTask = { id: number; kind_label: string; progress?: string };
type PlatformPayload = {
  platform: string;
  tasks?: PausedTask[];
  expected?: string;
  outline?: string;
};

const sourceIcon = {
  system: Bell,
  conversation: MessageCircle,
  task: Workflow,
} as const;
const sourceName = (p: Proposal) =>
  p.source === "system"
    ? "系统"
    : p.source === "conversation"
      ? `对话 #${p.source_id}`
      : `任务 #${p.source_id}`;

function when(ms: number) {
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return sameDay ? hm : `${d.getMonth() + 1}-${d.getDate()}`;
}

export function Inbox() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const list = useQuery({
    queryKey: ["proposals"],
    queryFn: () => InboxApi.list(),
    meta: { tables: ["proposals", "tasks"] },
  });
  const cards = (list.data ?? []).filter((p) => p.title.includes(query.trim()));
  const selected =
    cards.find((p) => String(p.id) === id) ?? (id ? undefined : cards[0]);

  return (
    <ListDetail
      hasSelection={!!id && !!selected}
      onBack={() => navigate("/inbox")}
      listToolbar={<SearchBox value={query} onChange={setQuery} />}
      list={
        cards.length === 0 ? (
          <Empty>
            {list.error
              ? `读不到待处理：${String(list.error)}`
              : "没有待处理的事项"}
          </Empty>
        ) : (
          <div className="flex flex-col gap-1">
            {cards.map((p) => {
              const Icon =
                sourceIcon[p.source as keyof typeof sourceIcon] ?? Bell;
              return (
                <Row
                  key={p.id}
                  selected={p.id === selected?.id}
                  onClick={() => navigate(`/inbox/${p.id}`)}
                  lead={
                    <Avatar>
                      <Icon />
                    </Avatar>
                  }
                  title={p.title}
                  sub={
                    inboxRowSubs[p.kind]?.(p) ||
                    (platformKinds.has(p.kind)
                      ? "已暂停，等你处理"
                      : p.items.length > 1 && !exclusiveKinds.has(p.kind)
                        ? `${p.items.length} 条 · ${sourceName(p)}`
                        : sourceName(p))
                  }
                  meta={when(p.created_at)}
                  owed
                />
              );
            })}
          </div>
        )
      }
      detail={
        selected ? (
          <Card key={`${selected.id}:${selected.updated_at}`} card={selected} />
        ) : (
          <Empty>
            <InboxIcon className="size-6 stroke-[1.5] text-t2" />
          </Empty>
        )
      }
    />
  );
}

function Card({ card }: { card: Proposal }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [checked, setChecked] = useState(() =>
    card.items.map((i) => i.checked),
  );
  const [edits, setEdits] = useState<Record<number, unknown>>({});
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const system = card.source === "system";
  const editable = card.kind === "schedule";

  useEffect(() => setError(undefined), [card.id]);

  const decide = async (fn: () => Promise<Proposal>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["proposals"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const approve = () => {
    const list: ItemEdit[] = [];
    card.items.forEach((item, index) => {
      const edit: ItemEdit = { index };
      if (checked[index] !== item.checked) edit.checked = checked[index];
      if (index in edits) edit.payload = edits[index];
      if (edit.checked !== undefined || edit.payload !== undefined)
        list.push(edit);
    });
    return decide(() =>
      InboxApi.approve(card.id, { updated_at: card.updated_at, edits: list }),
    );
  };

  const Custom = inboxCards[card.kind];
  if (Custom) return <Custom card={card} busy={busy} error={error} decide={decide} />;

  if (platformKinds.has(card.kind))
    return (
      <PlatformCard card={card} busy={busy} error={error} decide={decide} />
    );

  if (exclusiveKinds.has(card.kind))
    return (
      <div>
        <Title meta={`${sourceName(card)} · ${when(card.created_at)}`}>
          {card.title}
        </Title>
        <OptionButtons
          className="mt-6"
          options={card.items.map((item) => item.summary)}
          disabled={busy}
          onPick={(i) =>
            decide(() =>
              InboxApi.approve(card.id, {
                updated_at: card.updated_at,
                edits: card.items.map((_, j) => ({
                  index: j,
                  checked: j === i,
                })),
              }),
            )
          }
        />
        {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
      </div>
    );

  return (
    <div>
      <Title
        meta={`${sourceName(card)} · ${when(card.created_at)}${card.expires_at ? ` · ${when(card.expires_at)} 过期` : ""}`}
      >
        {card.title}
      </Title>
      <div className="mt-6 flex flex-col gap-1">
        {card.items.map((item, i) => (
          <ItemRow
            key={i}
            item={item}
            selectable={!system && card.items.length > 1}
            checked={checked[i] ?? true}
            onCheck={(v) =>
              setChecked((c) => c.map((x, j) => (j === i ? v : x)))
            }
            editing={editing && editable}
            payload={(edits[i] ?? item.payload) as Record<string, unknown>}
            onEdit={(p) => setEdits((e) => ({ ...e, [i]: p }))}
          />
        ))}
      </div>
      <div className="mt-6 flex gap-2">
        {system ? (
          <Button
            variant="primary"
            onClick={() => navigate("/settings/models")}
          >
            去设置
          </Button>
        ) : (
          <>
            <Button
              variant="primary"
              disabled={busy || !checked.some(Boolean)}
              onClick={approve}
            >
              同意
            </Button>
            {editable && (
              <Button
                disabled={busy}
                onClick={() => setEditing((v) => !v)}
                aria-pressed={editing}
              >
                修改
              </Button>
            )}
            <Button
              variant="text"
              disabled={busy}
              onClick={() => decide(() => InboxApi.reject(card.id))}
            >
              拒绝
            </Button>
          </>
        )}
      </div>
      {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
    </div>
  );
}

function ItemRow({
  item,
  selectable,
  checked,
  onCheck,
  editing,
  payload,
  onEdit,
}: {
  item: Item;
  selectable: boolean;
  checked: boolean;
  onCheck: (v: boolean) => void;
  editing: boolean;
  payload: Record<string, unknown>;
  onEdit: (p: Record<string, unknown>) => void;
}) {
  return (
    <div
      className={cn(
        "-mx-3 flex flex-col gap-2 rounded-xl px-3 py-2",
        !checked && "text-t2",
      )}
    >
      <label className="flex items-center gap-3">
        {selectable && (
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => onCheck(e.target.checked)}
            className="size-4 accent-t1"
          />
        )}
        <span className="min-w-0 flex-1">{item.summary}</span>
        {item.result && (
          <span className="text-t2">
            {item.result.message ?? item.result.status}
          </span>
        )}
      </label>
      {editing && typeof payload.rule === "string" && (
        <label
          className={cn(
            "grid grid-cols-[60px_1fr] items-center gap-3",
            selectable && "pl-7",
          )}
        >
          <span className="text-t2">规则</span>
          <Input
            value={payload.rule}
            className="font-mono"
            onChange={(e) => onEdit({ ...payload, rule: e.target.value })}
          />
        </label>
      )}
    </div>
  );
}

function PlatformCard({
  card,
  busy,
  error,
  decide,
}: {
  card: Proposal;
  busy: boolean;
  error?: string;
  decide: (fn: () => Promise<Proposal>) => Promise<void>;
}) {
  const item = card.items[0];
  const payload = (item?.payload ?? {}) as PlatformPayload;
  const done = card.status !== "pending";
  const tasks = payload.tasks ?? [];
  const boss = payload.platform === "boss";
  const name = boss ? "BOSS 直聘" : payload.platform;
  const first = tasks[0];
  const where = first?.progress
    ? ` · ${first.kind_label}${first.progress}时`
    : "";
  return (
    <div>
      <Title meta={`${when(card.created_at)}${where}`}>{card.title}</Title>
      {tasks.length > 0 && (
        <ul className="m-0 mt-12 list-none p-0 pl-9">
          {tasks.map((t) => (
            <li
              key={t.id}
              className="flex h-10 items-center justify-between gap-4"
            >
              <span>{t.kind_label}</span>
              <span className="text-t2">
                {t.progress ? `暂停于${t.progress}` : "已暂停"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {payload.expected && (
        <p className="mt-6 mb-0 pl-9 text-t2">
          页面上找不到「{payload.expected}」
        </p>
      )}
      {payload.outline && (
        <pre className="num mt-3 mb-0 ml-9 max-h-64 overflow-auto rounded-xl bg-fill px-4 py-3 text-xs leading-5 text-t2">
          {payload.outline}
        </pre>
      )}
      {!done && item && (
        <div className="mt-12 flex gap-2">
          <Button
            variant="primary"
            onClick={() =>
              void Browser.open(boss ? "boss" : `jobs:${payload.platform}`)
            }
          >
            {`打开 ${name}窗口`}
          </Button>
          <Button
            disabled={busy}
            onClick={() =>
              decide(() =>
                InboxApi.approve(card.id, {
                  updated_at: card.updated_at,
                  edits: [],
                }),
              )
            }
          >
            {item.summary}
          </Button>
        </div>
      )}
      {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
    </div>
  );
}
