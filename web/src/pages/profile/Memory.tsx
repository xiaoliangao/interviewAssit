// 资料 · 记忆（MEM-26，原型 r6-memory、r7-memory-conflict）：按偏好、近况、面试表现分组列出；
// 每条能看证据（原话、出处、时间）和来源，能改、能删、能确认候选。有争议的条目（红点）在详情里直接选，
// 选项来自后端出的 memory.conflict 卡片，和「待处理」里是同一张。数据来自 Memories（cmd/app/memories.go）。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookUser } from "lucide-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { ConfirmButton } from "@/components/confirm-button";
import { DateField } from "@/components/date-picker";
import { FieldRow, FieldTable } from "@/components/field-table";
import { Empty, GroupLabel, ListDetail, Row, Title } from "@/components/layout";
import { OptionButtons } from "@/components/option-buttons";
import { QuoteCard } from "@/components/quote-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Inbox, type Memory, Memories, type Proposal } from "@/mygo";

const groups: { type: string; label: string }[] = [
  { type: "preference", label: "偏好" },
  { type: "recent", label: "近况" },
  { type: "performance", label: "面试表现" },
];

const sourceLabel: Record<string, string> = {
  stated: "用户提供",
  observed: "外部观察",
  inferred: "模型推断",
};
const useLabel: Record<string, string> = {
  rank: "岗位打分",
  assistant: "助手",
  schedule: "面试安排",
  mock: "模拟面试",
};
const evidenceLabel: Record<string, string> = {
  conversation_item: "助手对话",
  message: "聊天消息",
  form: "网申表单",
  mock: "模拟面试",
  application: "投递记录",
  memory: "由其他记忆推出",
};

const md = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}-${d.getDate()}`;
};
const mdhm = (iso: string) => {
  const d = new Date(iso);
  return `${md(iso)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function rowSub(m: Memory) {
  const parts = [sourceLabel[m.source] ?? m.source];
  if (m.status === "candidate") parts.push("待确认");
  if (m.status === "disputed") parts.push("有争议");
  if (m.valid_to) parts.push(`有效期至 ${md(m.valid_to)}`);
  else if (m.source !== "stated" && m.evidence_count > 0)
    parts.push(`${m.evidence_count} 条证据`);
  else parts.push(md(m.recorded_at));
  return parts.join(" · ");
}

export function MemoryTab({
  factId,
  toolbar,
}: {
  factId?: number;
  toolbar: ReactNode;
}) {
  const navigate = useNavigate();
  const list = useQuery({
    queryKey: ["memories"],
    queryFn: () => Memories.list(),
    meta: {
      tables: [
        "memories",
        "memory_facts",
        "memory_evidence",
        "memory_tombstones",
      ],
    },
  });
  const all = list.data ?? [];
  // 详情的操作按钮（删除、修改、确认）放在详情工具栏里，用 portal 从详情组件渲染过去
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const selected =
    all.find((m) => m.fact_id === factId) ?? (factId ? undefined : all[0]);

  return (
    <ListDetail
      hasSelection={!!factId && !!selected}
      onBack={() => navigate("/profile/memory")}
      listToolbar={toolbar}
      detailToolbar={
        <div ref={setActions} className="no-drag flex items-center gap-2" />
      }
      list={
        all.length === 0 ? (
          <Empty>
            {list.error
              ? `读不到记忆：${list.error instanceof Error ? list.error.message : String(list.error)}`
              : "还没有记忆"}
          </Empty>
        ) : (
          groups.map((g) => {
            const rows = all.filter((m) => m.type === g.type);
            if (rows.length === 0) return null;
            return (
              <section key={g.type}>
                <GroupLabel count={rows.length}>{g.label}</GroupLabel>
                <div className="flex flex-col gap-1">
                  {rows.map((m) => (
                    <Row
                      key={m.fact_id}
                      selected={m.fact_id === selected?.fact_id}
                      onClick={() => navigate(`/profile/memory/${m.fact_id}`)}
                      title={m.content}
                      sub={rowSub(m)}
                      owed={m.status === "disputed"}
                    />
                  ))}
                </div>
              </section>
            );
          })
        )
      }
      detail={
        selected ? (
          <MemoryDetail
            key={`${selected.fact_id}:${selected.version}`}
            memory={selected}
            actions={actions}
          />
        ) : (
          <Empty>
            <BookUser className="size-6 stroke-[1.5] text-t2" />
          </Empty>
        )
      }
    />
  );
}

function MemoryDetail({
  memory,
  actions,
}: {
  memory: Memory;
  actions: HTMLElement | null;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const detail = useQuery({
    queryKey: ["memories", memory.fact_id, memory.id],
    queryFn: () => Memories.get(memory.id),
  });
  const [editing, setEditing] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const m = detail.data?.current ?? memory;
  const evidence = detail.data?.evidence ?? [];
  const older = (detail.data?.versions ?? []).filter((v) => v.id !== m.id);

  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["memories"] });
      after?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const firstSource = evidence[0]
    ? evidenceLabel[evidence[0].source_kind]
    : undefined;
  const meta = [
    sourceLabel[m.source] ?? m.source,
    md(m.recorded_at),
    firstSource,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div>
      {actions &&
        createPortal(
          <>
            <ConfirmButton
              label="删除"
              armedLabel="确认删除"
              variant="text"
              disabled={busy}
              onArmedChange={setConfirmForget}
              onConfirm={() =>
                act(
                  () => Memories.forget(m.fact_id),
                  () => navigate("/profile/memory"),
                )
              }
            />
            {!editing && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                修改
              </Button>
            )}
            {m.status === "candidate" && (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => act(() => Memories.confirm(m.fact_id))}
              >
                确认
              </Button>
            )}
          </>,
          actions,
        )}
      {confirmForget && (
        <p className="mt-0 mb-6 text-t2">
          删除后立刻不再使用；已有备份里的旧内容随备份轮换淘汰。
        </p>
      )}

      {editing ? (
        <EditForm
          memory={m}
          busy={busy}
          onCancel={() => setEditing(false)}
          onSave={(e) =>
            act(
              () => Memories.update(e),
              () => setEditing(false),
            )
          }
        />
      ) : (
        <Title meta={meta}>{m.content}</Title>
      )}

      {evidence.length > 0 && (
        <div className="mt-8 flex flex-col gap-2">
          {evidence.map((e) => (
            <QuoteCard
              key={`${e.source_kind}:${e.source_ref}`}
              source={evidenceLabel[e.source_kind] ?? e.source_kind}
              time={mdhm(e.at)}
            >
              {e.quote || "原话已清除"}
            </QuoteCard>
          ))}
        </div>
      )}

      {m.status === "disputed" && <Conflict memory={m} />}

      <FieldTable className="mt-8">
        <FieldRow label="用途">
          {m.uses.map((u) => useLabel[u] ?? u).join("、") || "—"}
        </FieldRow>
        <FieldRow label="发送内容">
          仅发送「{m.send_form || m.content}」
        </FieldRow>
        {m.condition && <FieldRow label="适用条件">{m.condition}</FieldRow>}
        <FieldRow label="有效期">
          {m.valid_to
            ? `${m.valid_from ? `${md(m.valid_from)} 至 ` : ""}${md(m.valid_to)}，之后自动失效`
            : "长期"}
        </FieldRow>
        {m.target_id !== 0 && (
          <FieldRow label="作用域">仅当前求职方向</FieldRow>
        )}
      </FieldTable>

      {older.length > 0 && (
        <section className="mt-10">
          <h2 className="m-0 mb-3 text-xs leading-4 font-semibold text-t2">
            历史版本
          </h2>
          <div className="flex flex-col gap-2">
            {older.map((v) => (
              <div key={v.id} className="grid grid-cols-[1fr_auto] gap-4">
                <span className="text-t2">{v.content || "内容已清除"}</span>
                <span className="num text-xs leading-5 text-t2">
                  {md(v.recorded_at)} 至{" "}
                  {v.superseded_at ? md(v.superseded_at) : "今"}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {error && <p className="mt-6 text-t1">{error}</p>}
    </div>
  );
}

// 有争议：在这里直接选，选项就是 memory.conflict 卡片的条目（保留原来的 / 换成新的，互斥，只能选一项）。
function Conflict({ memory }: { memory: Memory }) {
  const client = useQueryClient();
  const cards = useQuery({
    queryKey: ["proposals"],
    queryFn: () => Inbox.list(),
    meta: { tables: ["proposals"] },
  });
  // 冲突卡片的条目 payload 带 original_version_id、replacement_version_id（M 的约定），按编号找到这一条的那张
  const card = (cards.data ?? []).find(
    (p: Proposal) =>
      p.kind === "memory.conflict" &&
      p.status === "pending" &&
      p.items.some((i) => {
        const v = i.payload as {
          original_version_id?: number;
          replacement_version_id?: number;
        };
        return (
          v?.replacement_version_id === memory.id ||
          v?.original_version_id === memory.id ||
          i.target === `memories/${memory.id}`
        );
      }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // 「保留原来的」指的是哪条：按卡片里的原版本编号读出来写在标题下面
  const originalId = card?.items
    .map(
      (i) =>
        (i.payload as { original_version_id?: number })?.original_version_id,
    )
    .find((id) => id && id !== memory.id);
  const original = useQuery({
    queryKey: ["memories", "version", originalId],
    enabled: !!originalId,
    queryFn: () =>
      Memories.get(originalId!).then(
        (d) => d.versions.find((v) => v.id === originalId) ?? d.current,
      ),
  });
  if (!card) return null;

  const choose = async (index: number) => {
    setBusy(true);
    setError(undefined);
    try {
      await Inbox.approve(card.id, {
        updated_at: card.updated_at,
        edits: card.items.map((_, i) => ({ index: i, checked: i === index })),
      });
      await client.invalidateQueries({ queryKey: ["memories"] });
      await client.invalidateQueries({ queryKey: ["proposals"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-8">
      <div className="flex items-center gap-2 font-semibold">
        <span className="size-2 rounded-full bg-seal" aria-hidden />
        {card.title}
      </div>
      {original.data && (
        <p className="mt-1 mb-0 pl-4 text-t2">
          原来是「{original.data.content}」
        </p>
      )}
      <OptionButtons
        className="mt-4"
        options={card.items.map((item) => item.summary)}
        disabled={busy}
        onPick={choose}
      />
      {error && <p className="mt-3">{error}</p>}
    </section>
  );
}

function EditForm({
  memory,
  busy,
  onCancel,
  onSave,
}: {
  memory: Memory;
  busy: boolean;
  onCancel: () => void;
  onSave: (e: {
    fact_id: number;
    base_version: number;
    content: string | null;
    send_form: string | null;
    condition: string | null;
    uses: Memory["uses"];
    valid_from: string | null;
    valid_to: string | null;
    clear_valid: boolean;
  }) => void;
}) {
  const [content, setContent] = useState(memory.content);
  const [sendForm, setSendForm] = useState(memory.send_form);
  const [condition, setCondition] = useState(memory.condition);
  const [validTo, setValidTo] = useState(
    memory.valid_to ? memory.valid_to.slice(0, 10) : "",
  );

  return (
    <form
      className="grid grid-cols-[112px_1fr] items-center gap-x-4 gap-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          fact_id: memory.fact_id,
          base_version: memory.version,
          content: content.trim() === memory.content ? null : content.trim(),
          send_form:
            sendForm.trim() === memory.send_form ? null : sendForm.trim(),
          condition:
            condition.trim() === memory.condition ? null : condition.trim(),
          uses: memory.uses,
          valid_from: memory.valid_from,
          valid_to: validTo
            ? new Date(`${validTo}T23:59:59`).toISOString()
            : null,
          clear_valid: !validTo && !!memory.valid_to,
        });
      }}
    >
      <label className="text-t2" htmlFor="memory-content">
        内容
      </label>
      <Input
        id="memory-content"
        value={content}
        onChange={(e) => setContent(e.target.value)}
      />
      <label className="text-t2" htmlFor="memory-send">
        发送内容
      </label>
      <Input
        id="memory-send"
        value={sendForm}
        onChange={(e) => setSendForm(e.target.value)}
      />
      <label className="text-t2" htmlFor="memory-condition">
        适用条件
      </label>
      <Input
        id="memory-condition"
        value={condition}
        onChange={(e) => setCondition(e.target.value)}
      />
      <label className="text-t2" htmlFor="memory-valid">
        有效期至
      </label>
      <DateField id="memory-valid" className="w-44" clearable value={validTo} onChange={setValidTo} />
      <span />
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !content.trim()}>
          保存
        </Button>
        <Button type="button" variant="text" onClick={onCancel}>
          取消
        </Button>
      </div>
    </form>
  );
}
