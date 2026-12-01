// 助手浮窗（AGT-28）：点右下角的 Xy（Launcher.tsx）、⌘J 或侧栏「助手」打开，浮在 Xy 那一角，不占栏宽；对话记录也在浮窗里。
// Esc 收起。
// 标题栏右边：对话记录、新对话、放大 / 还原、收起（收起后对话还在，再打开接着聊）。
// 消息和粘贴外部内容的版式照原型第三轮方案 B（r3/panel）和第十轮（r10/agent-paste）。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUp,
  Bell,
  Check,
  ChevronRight,
  CircleSlash,
  FoldVertical,
  Clipboard,
  History,
  LoaderCircle,
  Maximize2,
  MessageCircle,
  Minimize2,
  Minus,
  Plus,
  Square,
  X,
} from "lucide-react";
import {
  type ClipboardEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router";
import { ConfirmButton } from "@/components/confirm-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useShell } from "@/app/shell-state";
import { ResizeHandle } from "@/components/resize-handle";
import { cn } from "@/lib/utils";
import { ScoreRing } from "@/components/score-ring";
import { Agenda, Assistant, type Conversation, events, Inbox, Memories, Web } from "@/mygo";
import {
  type ExternalBlock,
  type ImportedJob,
  type ItemView,
  type SendMode,
  toItems,
} from "./data";
import { message } from "@/pages/profile/catalog";
import { Markdown } from "./Markdown";

// 插话的修饰键：Windows 上是 Ctrl
const MOD = /Windows/.test(navigator.userAgent) ? "Ctrl " : "⌘";

// 粘贴超过这个长度或行数就当成外部内容（JD、邮件、聊天记录），不算你写的话
const EXTERNAL_MIN_CHARS = 100;
const EXTERNAL_MIN_LINES = 3;

// 空对话的推荐问题（AGT-33，12-01 改）：后端按当前方向的记忆和现状生成，有缓存；还没生成好时按现状用规则挑。
// 点一下填进输入框（不直接发，发不发你定）。资料、方向、岗位、投递、面试、记忆变了都重取，后端据此判断要不要重新生成。
const SUGGESTION_TABLES = [
  "assistant_suggestions",
  "claims",
  "targets",
  "jobs",
  "applications",
  "interviews",
  "memories",
];

export function AssistantPanel({ open }: { open: boolean }) {
  const shell = useShell();
  const client = useQueryClient();
  const [conversationId, setConversationId] = useState<number>();
  const [showHistory, setShowHistory] = useState(false);
  // 「整理对话」（AGT-17 的手动入口）：输入框上方展开一行，可以附一句重点
  const [organizing, setOrganizing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [fill, setFill] = useState<{ text: string; at: number }>();
  const side = shell.launcher.side;
  // 别的页面要助手开一段新对话（如资料页的「访谈」）：清到新对话，输入框里放好那句话
  useEffect(() => {
    if (!shell.prompt) return;
    setConversationId(undefined);
    setShowHistory(false);
    setFill(shell.prompt);
  }, [shell.prompt]);

  const conversation = useQuery({
    queryKey: ["conversations", conversationId],
    queryFn: () => Assistant.show(conversationId!),
    enabled: conversationId !== undefined,
  });
  const busy = conversation.data?.conversation.status === "active";
  const items = conversation.data ? toItems(conversation.data) : [];
  const suggestions = useQuery({
    queryKey: ["assistant_suggestions"],
    queryFn: () => Assistant.suggestions(),
    meta: { tables: SUGGESTION_TABLES },
    enabled: open && !showHistory && items.length === 0,
  });
  // 先落库再推：收到记录或状态就从库里重取这段对话
  useEffect(() => {
    const refresh = (id: number) =>
      void client.invalidateQueries({ queryKey: ["conversations", id] });
    const offs: (() => void)[] = [];
    try {
      offs.push(events.agentItem.on((item) => refresh(item.conversation_id)));
      offs.push(events.agentSentence.on((e) => refresh(e.conversation_id)));
      offs.push(
        events.agentStatus.on((c) => {
          refresh(c.id);
          void client.invalidateQueries({
            queryKey: ["conversations"],
            exact: true,
          });
        }),
      );
    } catch {}
    return () => offs.forEach((off) => off());
  }, [client]);

  return (
    <aside
      className={cn(
        "panel-in absolute bottom-4 z-30 flex min-h-0 flex-col overflow-hidden rounded-2xl bg-raised shadow-[0_16px_40px_var(--shade),0_0_0_var(--hair)_var(--edge)]",
        // 开在呼出按钮那一边
        side === "left"
          ? "left-4 origin-bottom-left"
          : "right-4 origin-bottom-right",
        !open && "hidden",
      )}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) shell.closePanel();
      }}
      style={
        expanded
          ? {
              width: "min(760px, calc(100% - 32px))",
              height: "calc(100% - 32px)",
            }
          : {
              width: `min(${shell.widths.panel}px, calc(100% - 32px))`,
              height: "min(640px, calc(100% - 32px))",
            }
      }
      aria-label="助手"
    >
      {!expanded &&
        (side === "left" ? (
          <ResizeHandle
            pane="panel"
            edge="right"
            label="调整助手宽度"
            style={{ right: 0 }}
          />
        ) : (
          <ResizeHandle
            pane="panel"
            edge="left"
            label="调整助手宽度"
            style={{ left: 0 }}
          />
        ))}
      <div className="flex h-12 flex-none items-center gap-1 pr-2 pl-4">
        <MessageCircle className="size-[18px] flex-none stroke-[1.5] text-t2" />
        <span className="ml-1 min-w-0 flex-1 truncate font-semibold">
          {showHistory
            ? "对话记录"
            : (conversation.data?.conversation.title ?? "Xy")}
        </span>
        <Button
          variant="icon"
          className={cn(showHistory && "bg-sel text-t1")}
          aria-label="对话记录"
          title="对话记录"
          aria-pressed={showHistory}
          onClick={() => setShowHistory((v) => !v)}
        >
          <History />
        </Button>
        {!showHistory && conversationId !== undefined && items.length > 0 && (
          <Button
            variant="icon"
            className={cn(organizing && "bg-sel text-t1")}
            aria-label="整理对话"
            title="整理对话"
            aria-pressed={organizing}
            disabled={busy}
            onClick={() => setOrganizing((v) => !v)}
          >
            <FoldVertical />
          </Button>
        )}
        <Button
          variant="icon"
          aria-label="新对话"
          title="新对话"
          onClick={() => {
            setConversationId(undefined);
            setShowHistory(false);
          }}
        >
          <Plus />
        </Button>
        <Button
          variant="icon"
          aria-label={expanded ? "还原" : "放大"}
          title={expanded ? "还原" : "放大"}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </Button>
        <Button
          variant="icon"
          aria-label="收起"
          title="收起"
          onClick={shell.closePanel}
        >
          <Minus />
        </Button>
      </div>

      {showHistory ? (
        <HistoryList
          onPick={(id) => {
            setConversationId(id);
            setShowHistory(false);
          }}
          onDeleted={(id) => {
            if (id === conversationId) setConversationId(undefined);
          }}
        />
      ) : (
        <>
          {items.length === 0 ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pt-2 pb-4">
              {(suggestions.data ?? []).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setFill({ text: q, at: Date.now() })}
                  className="rounded-xl bg-fill px-4 py-2.5 text-left outline-none transition-colors duration-120 ease-ui hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1 active:scale-[0.99]"
                >
                  {q}
                </button>
              ))}
            </div>
          ) : (
            <Thread items={items} compacting={conversation.data?.compacting ?? false} />
          )}
          {organizing && conversationId !== undefined && !busy && (
            <OrganizeBar id={conversationId} onClose={() => setOrganizing(false)} />
          )}
          <Composer
            key={conversationId ?? "new"}
            busy={busy}
            fill={fill}
            onSend={async (input) => {
              const id = conversationId ?? (await Assistant.create("")).id;
              setConversationId(id);
              // 截图识别出的文字先交给进度识别（PRG-16）：识别成进度变化就出一张待处理卡片，挂在这块外部内容后面
              const external = await Promise.all(
                input.external.map(async (block) =>
                  block.source === "截图" && !block.proposal_id
                    ? { ...block, proposal_id: (await Agenda.fromText(block.text, id)) || undefined }
                    : block,
                ),
              );
              await Assistant.send(id, {
                ...input,
                external,
                client_id: crypto.randomUUID(),
              });
              await client.invalidateQueries({
                queryKey: ["conversations", id],
              });
            }}
            onStop={async () => {
              if (conversationId === undefined) return [];
              const result = await Assistant.stop(conversationId);
              return result.pending.map((p) => p.text).filter(Boolean);
            }}
          />
        </>
      )}
    </aside>
  );
}

// 对话记录（AGT-31、32）：标题是第一轮回答后自动起的；行末「删除」悬停才出现，点一下变「确认删除」，再点才删。
// 正在回答的先停下再删；删的是当前这段就回到新对话。
function HistoryList({
  onPick,
  onDeleted,
}: {
  onPick: (id: number) => void;
  onDeleted: (id: number) => void;
}) {
  const client = useQueryClient();
  const [armed, setArmed] = useState<number>();
  const [error, setError] = useState<string>();
  const list = useQuery({
    queryKey: ["conversations"],
    queryFn: () => Assistant.list(),
    meta: { tables: ["conversations"] },
  });
  const rows = list.data ?? [];
  const remove = async (c: Conversation) => {
    setError(undefined);
    try {
      if (c.status === "active") await Assistant.stop(c.id);
      // 停下后后台任务要一会儿才退出，第一轮后的命名也可能还在跑：「正在进行」时稍等重试，最多约 5 秒
      for (let i = 0; ; i++) {
        try {
          await Assistant.delete(c.id);
          break;
        } catch (e) {
          if (i >= 16 || !message(e).includes("正在进行")) throw e;
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      onDeleted(c.id);
      await client.invalidateQueries({ queryKey: ["conversations"] });
    } catch (e) {
      setError(message(e));
    }
  };
  if (rows.length === 0)
    return (
      <div className="grid flex-1 place-items-center text-t2">没有对话记录</div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pb-3">
      {error && <p className="m-0 px-3 py-1 text-seal">{error}</p>}
      {rows.map((c) => {
        const holding = armed === c.id;
        return (
          <div
            key={c.id}
            data-conversation={c.id}
            className="group flex h-9 flex-none items-center rounded-lg transition-colors duration-120 ease-ui focus-within:bg-hover hover:bg-hover"
          >
            <button
              type="button"
              onClick={() => onPick(c.id)}
              className="flex h-full min-w-0 flex-1 items-center justify-between gap-3 rounded-lg px-3 text-left outline-none focus-visible:outline-2 focus-visible:outline-t1"
            >
              <span className="truncate">{c.title}</span>
              <span
                className={cn(
                  "num flex-none text-xs leading-4 text-t2",
                  holding ? "hidden" : "group-focus-within:hidden group-hover:hidden",
                )}
              >
                {formatDay(c.updated_at)}
              </span>
            </button>
            <div
              className={cn(
                "flex-none pr-1",
                holding ? "block" : "hidden group-focus-within:block group-hover:block",
              )}
            >
              <ConfirmButton
                size="sm"
                variant="text"
                label="删除"
                armedLabel="确认删除"
                onArmedChange={(on) => setArmed(on ? c.id : undefined)}
                onConfirm={() => remove(c)}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function formatDay(ms: number) {
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function Thread({ items, compacting }: { items: ItemView[]; compacting: boolean }) {
  const end = useRef<HTMLDivElement>(null);
  // 新记录进来滚到底。用块体：较新的 Chromium 里 scrollIntoView 返回 Promise，不能当清理函数返回
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [items.length, compacting]);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
      <div className="mt-auto flex flex-col gap-6 py-4">
        {items.map((item) => (
          <Item key={item.key} item={item} />
        ))}
        {compacting && (
          // 自动压缩或「整理对话」进行中（12-01 加）：完成后变成「以上对话已整理」那条分隔线
          <div className="flex items-center justify-center gap-1.5 text-xs leading-4 text-t2">
            <LoaderCircle className="size-3.5 animate-spin stroke-[1.5]" />
            正在整理较早的对话
          </div>
        )}
        <div ref={end} />
      </div>
    </div>
  );
}

const toolIcon = {
  started: <LoaderCircle className="size-[18px] animate-spin stroke-[1.5]" />,
  done: <Check className="size-[18px] stroke-[1.5]" />,
  error: <X className="size-[18px] stroke-[1.5]" />,
  interrupted: <CircleSlash className="size-[18px] stroke-[1.5]" />,
};

// WebKit 支持 field-sizing 时，输入框高度完全交给 CSS
const autoSized =
  typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

// 这次回答用了哪几条记忆（MEM-27）：默认收着，展开时按版本编号读出当时发给模型的说法；点一条去记忆页
function UsedMemories({ ids }: { ids: number[] }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const used = useQuery({
    queryKey: ["memories", "used", ids.join(",")],
    enabled: open,
    queryFn: () =>
      Promise.all(
        ids.map((id) =>
          Memories.get(id)
            .then((d) => d.versions.find((v) => v.id === id) ?? d.current)
            .catch(() => null),
        ),
      ),
  });
  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-6 items-center gap-1 rounded-md text-xs text-t2 outline-none hover:text-t1 focus-visible:outline-2 focus-visible:outline-t1"
      >
        <ChevronRight
          className={cn(
            "size-3.5 stroke-[1.5] transition-transform duration-120 ease-ui",
            open && "rotate-90",
          )}
        />
        用了 {ids.length} 条记忆
      </button>
      {open && (
        <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 pl-[18px] text-t2">
          {(used.data ?? []).map((m, i) =>
            m ? (
              <li key={m.id}>
                <button
                  type="button"
                  className="text-left hover:text-t1"
                  onClick={() => navigate(`/profile/memory/${m.fact_id}`)}
                >
                  {m.send_form || m.content}
                </button>
              </li>
            ) : (
              <li key={ids[i]}>这条记忆已删除</li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}

function Item({ item }: { item: ItemView }) {
  switch (item.kind) {
    case "user":
      return (
        <div className="max-w-[300px] self-end rounded-2xl bg-t1 px-4 py-3 whitespace-pre-wrap text-on-ink select-text">
          {item.text}
        </div>
      );
    case "external":
      return (
        <ExternalCard
          text={item.text}
          source={item.source}
          className="self-end"
        />
      );
    case "assistant":
      return (
        <div>
          <div className="select-text">
            <Markdown text={item.text} cite={(id) => <CitationChip id={id} />} />
          </div>
          {item.hits && <Hits jobs={item.hits} />}
          {item.memories && <UsedMemories ids={item.memories} />}
        </div>
      );
    case "tool":
      return (
        <div
          className={cn(
            "grid h-7 grid-cols-[24px_1fr] items-center gap-2",
            item.state === "started" ? "text-t1" : "text-t2",
          )}
        >
          <span className="grid place-items-center">
            {toolIcon[item.state]}
          </span>
          <span className="flex min-w-0 justify-between gap-2">
            {/* 失败的写明「未成功」（12-01 加）：只有 ✕ 时容易看成「不能改」 */}
            <span className="truncate">
              {item.state === "error" ? `${item.label}未成功` : item.label}
            </span>
            {item.count != null && (
              <span className="num text-xs leading-5">{item.count}</span>
            )}
          </span>
        </div>
      );
    case "event":
      return (
        <div className="grid grid-cols-[24px_1fr] items-start gap-2 text-t2">
          <span className="grid h-5 place-items-center">
            <Bell className="size-4 stroke-[1.5]" />
          </span>
          <span>{item.text}</span>
        </div>
      );
    case "proposal":
      return <ProposalCard id={item.proposalId} />;
    case "divider":
      return item.detail ? (
        <Summary text={item.text} detail={item.detail} />
      ) : (
        <div className="text-center text-xs leading-4 text-t2">{item.text}</div>
      );
  }
}

// 「以上对话已整理」：点开看压缩摘要（目标、要求、进展、已定的事、下一步、涉及的记录），默认收着
function Summary({ text, detail }: { text: string; detail: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-6 items-center gap-1 rounded-md text-xs text-t2 outline-none hover:text-t1 focus-visible:outline-2 focus-visible:outline-t1"
      >
        <ChevronRight
          className={cn("size-3.5 stroke-[1.5] transition-transform duration-120 ease-ui", open && "rotate-90")}
        />
        {text}
      </button>
      {open && (
        <div className="mt-2 w-full rounded-xl bg-fill px-4 py-3 text-xs leading-5 text-t2 select-text">
          <Markdown text={detail} cite={() => null} />
        </div>
      )}
    </div>
  );
}

// 「整理对话」那一行：重点可以不填；点「整理」后后台把较早的对话总结成摘要
function OrganizeBar({ id, onClose }: { id: number; onClose: () => void }) {
  const client = useQueryClient();
  const [focus, setFocus] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await Assistant.organize(id, focus.trim());
      await client.invalidateQueries({ queryKey: ["conversations", id] });
      onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-none flex-col gap-1 px-4 pb-2">
      <div className="flex items-center gap-2">
        <Input
          aria-label="整理的重点"
          placeholder="重点"
          value={focus}
          autoFocus
          onChange={(e) => setFocus(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void run();
            if (e.key === "Escape") onClose();
          }}
          className="min-w-0 flex-1"
        />
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void run()}>
          整理
        </Button>
        <Button size="sm" variant="text" onClick={onClose}>
          取消
        </Button>
      </div>
      {error && <p className="m-0 text-xs leading-4 text-seal">{error}</p>}
    </div>
  );
}

// 确认卡片：对话里和「待处理」里是同一张（AGT-24），处理走同一套接口；要改条目去「待处理」。
function ProposalCard({ id }: { id: number }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const card = useQuery({
    queryKey: ["proposals", id],
    queryFn: () => Inbox.get(id),
  });
  const [error, setError] = useState<string>();
  const c = card.data;
  if (!c) return null;
  const pending = c.status === "pending";
  const decide = async (fn: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["proposals"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div>
      <div className="flex items-center gap-2 font-semibold">
        {pending && <i className="size-2 flex-none rounded-full bg-seal" />}
        {c.title}
      </div>
      <div className="mt-3 flex flex-col gap-1 rounded-xl bg-fill-hover px-4 py-3">
        {c.items.map((line, i) => (
          <span key={i} className={cn(!line.checked && "text-t2 line-through")}>
            {line.summary}
            {line.result?.message && (
              <span className="text-t2"> · {line.result.message}</span>
            )}
          </span>
        ))}
      </div>
      {pending ? (
        <div className="mt-3 flex gap-2">
          <Button
            variant="primary"
            onClick={() =>
              decide(() =>
                Inbox.approve(c.id, { updated_at: c.updated_at, edits: [] }),
              )
            }
          >
            同意
          </Button>
          <Button onClick={() => navigate(`/inbox/${c.id}`)}>修改</Button>
          <Button
            variant="text"
            onClick={() => decide(() => Inbox.reject(c.id))}
          >
            拒绝
          </Button>
        </div>
      ) : (
        <div className="mt-2 text-xs leading-4 text-t2">
          {statusNames[c.status] ?? c.status}
        </div>
      )}
      {error && (
        <p className="mt-2 mb-0 text-xs leading-4 text-seal">{error}</p>
      )}
    </div>
  );
}

const statusNames: Record<string, string> = {
  approved: "已同意",
  done: "已完成",
  partial: "部分完成",
  rejected: "已拒绝",
  expired: "已过期",
};

function ExternalCard({
  text,
  source,
  className,
  menu,
}: {
  text: string;
  source: string;
  className?: string;
  menu?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "w-full max-w-[352px] rounded-2xl bg-raised px-4 py-3 shadow-[0_0_0_var(--hair)_var(--edge),0_1px_2px_var(--shade)]",
        className,
      )}
    >
      <div className="-ml-1 grid grid-cols-[24px_1fr_auto] items-center gap-1 font-medium">
        <span className="grid place-items-center text-t2">
          <Clipboard className="size-[18px] stroke-[1.5]" />
        </span>
        外部内容
        {menu ?? (
          <span className="num text-xs leading-4 font-normal text-t2">
            {source} · {text.length} 字
          </span>
        )}
      </div>
      <p className="mt-2 mb-0 line-clamp-2 text-t2">{text}</p>
    </div>
  );
}

function Composer({
  busy,
  fill,
  onSend,
  onStop,
}: {
  busy: boolean;
  fill?: { text: string; at: number };
  onSend: (input: {
    text: string;
    external: ExternalBlock[];
    mode: SendMode;
  }) => Promise<void>;
  onStop: () => Promise<string[]>;
}) {
  const [text, setText] = useState("");
  const [external, setExternal] = useState<ExternalBlock[]>([]);
  const [error, setError] = useState<string>();
  const field = useRef<HTMLTextAreaElement>(null);

  // 点了建议的问题：填进来，光标放到末尾
  useEffect(() => {
    if (!fill) return;
    setText(fill.text);
    requestAnimationFrame(() => {
      const el = field.current;
      el?.focus();
      el?.setSelectionRange(fill.text.length, fill.text.length);
    });
  }, [fill]);

  // 输入框随内容长高，最多 8 行。能用 CSS 的 field-sizing 就交给浏览器量（不碰高度）；
  // 不能用时手动量，但输入法选词（marked text）期间不动高度：先压成 0 再量会让 WebKit 把正在拼的字和灰色联想压扁成几个像素
  const composing = useRef(false);
  const resize = () => {
    const el = field.current;
    if (!el || autoSized || composing.current) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 8 * 20)}px`;
  };
  useEffect(resize, [text]);

  const empty = text.trim() === "" && external.length === 0;

  const submit = async (mode: SendMode) => {
    if (empty) return;
    setError(undefined);
    try {
      await onSend({ text: text.trim(), external, mode });
      setText("");
      setExternal([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法选词时的回车不算发送
    if (
      e.key !== "Enter" ||
      e.nativeEvent.isComposing ||
      e.keyCode === 229 ||
      e.shiftKey
    )
      return;
    e.preventDefault();
    if (!busy) void submit("send");
    // 插话：macOS 是 ⌘回车，Windows 是 Ctrl+回车（12-01 补：原来只认 ⌘，Windows 上按不出插话）
    else void submit(e.metaKey || e.ctrlKey ? "interrupt" : "append");
  };

  // 截图：在本机识别成文字，按外部内容处理（PRG-16）；图片本身不留存、不发出
  const [reading, setReading] = useState(false);
  const addImages = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return false;
    setReading(true);
    setError(undefined);
    try {
      for (const file of images) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000)
          binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        const text = await Agenda.recognize(btoa(binary));
        setExternal((list) => [...list, { text, source: "截图" }]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
    return true;
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files];
    if (files.some((f) => f.type.startsWith("image/"))) {
      e.preventDefault();
      void addImages(files);
      return;
    }
    const pasted = e.clipboardData.getData("text/plain");
    if (
      pasted.length < EXTERNAL_MIN_CHARS &&
      pasted.split("\n").length < EXTERNAL_MIN_LINES
    )
      return;
    e.preventDefault();
    setExternal((list) => [...list, { text: pasted, source: "粘贴" }]);
  };

  // 改回「我自己写的」：放回输入框，作为你的话发送
  const toOwn = (i: number) => {
    const block = external[i]!;
    setExternal((list) => list.filter((_, j) => j !== i));
    setText((t) => (t ? `${t}\n${block.text}` : block.text));
    field.current?.focus();
  };

  return (
    <div className="flex-none px-4 pt-3 pb-4">
      {external.length > 0 && (
        <div className="mb-2 flex flex-col gap-2">
          {external.map((block, i) => (
            <ExternalCard
              key={i}
              text={block.text}
              source={block.source}
              menu={
                <DropdownMenu>
                  <DropdownMenuTrigger className="num rounded-md px-1 text-xs leading-5 font-normal text-t2 outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-t1">
                    {block.source} · {block.text.length} 字
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => toOwn(i)}>
                      改为我自己写的
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() =>
                        setExternal((list) => list.filter((_, j) => j !== i))
                      }
                    >
                      移除
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              }
            />
          ))}
        </div>
      )}
      {reading && <p className="m-0 mb-2 px-4 text-xs leading-4 text-t2">正在识别截图</p>}
      <div
        className="flex min-h-11 items-end gap-2 rounded-[22px] bg-fill py-1.5 pr-1.5 pl-4"
        onDragOver={(e) => {
          if ([...e.dataTransfer.items].some((i) => i.type.startsWith("image/"))) e.preventDefault();
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files];
          if (files.some((f) => f.type.startsWith("image/"))) {
            e.preventDefault();
            void addImages(files);
          }
        }}
      >
        <textarea
          ref={field}
          rows={1}
          value={text}
          placeholder="消息"
          onChange={(e) => setText(e.target.value)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
            resize();
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          className="max-h-40 min-w-0 flex-1 resize-none self-center bg-transparent py-1.5 leading-5 text-t1 outline-none [field-sizing:content] placeholder:text-t2"
        />
        {busy ? (
          <button
            type="button"
            aria-label="停止"
            onClick={async () => {
              const queued = await onStop();
              if (queued.length > 0)
                setText((t) => [...queued, t].filter(Boolean).join("\n"));
            }}
            className="grid size-8 flex-none place-items-center rounded-full bg-t1 text-on-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
          >
            <Square className="size-3 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            aria-label="发送"
            disabled={empty}
            onClick={() => void submit("send")}
            className="grid size-8 flex-none place-items-center rounded-full bg-t1 text-on-ink outline-none transition-opacity duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1 disabled:opacity-35"
          >
            <ArrowUp className="size-[18px] stroke-2" />
          </button>
        )}
      </div>
      {busy && (
        // 三组都不许折断（12-01 改：原来 400 宽的浮窗里被挤成一字一行）；按键用符号，比「回车」窄
        <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-2 text-xs leading-4 text-t2">
          <Key keys="↩" label="本轮结束后发送" on />
          <Key keys={`${MOD}↩`} label="插话" />
          <Key keys="⇧↩" label="换行" />
        </div>
      )}
      {error && (
        <p className="m-0 px-4 pt-2 text-xs leading-4 text-seal">{error}</p>
      )}
    </div>
  );
}

function Key({
  keys,
  label,
  on,
}: {
  keys: string;
  label: string;
  on?: boolean;
}) {
  return (
    <span className={cn("inline-flex flex-none items-center gap-1.5 whitespace-nowrap", on && "text-t1")}>
      <kbd
        className={cn(
          "rounded px-1.5 font-sans text-[11px] leading-4 font-medium",
          on
            ? "bg-t1 text-on-ink"
            : "bg-fill text-t1 shadow-[inset_0_calc(var(--hair)*-1)_0_var(--edge)]",
        )}
      >
        {keys}
      </kbd>
      {label}
    </span>
  );
}

// 联网搜岗位得分最高的几条（原型 r8-agent-jobs）：点一条去岗位页
function Hits({ jobs }: { jobs: ImportedJob[] }) {
  const navigate = useNavigate();
  return (
    <div className="-mx-3 mt-2 flex flex-col gap-1">
      {jobs.map((j) => (
        <button
          key={j.job_id}
          type="button"
          onClick={() => navigate(`/jobs/${j.job_id}`)}
          className="grid grid-cols-[36px_1fr_auto] items-center gap-x-3 rounded-xl px-3 py-2 text-left outline-none transition-colors duration-120 ease-ui hover:bg-hover focus-visible:outline-2 focus-visible:outline-t1"
        >
          <span className="grid size-9 place-items-center rounded-[10px] bg-fill font-semibold text-t2">
            {j.company.slice(0, 1)}
          </span>
          <span className="min-w-0">
            <span className="block truncate font-medium">{j.title}</span>
            <span className="block truncate text-t2">
              {[j.company, j.city, "官网"].filter(Boolean).join(" · ")}
            </span>
          </span>
          <ScoreRing resume={j.resume_score} target={j.target_score} />
        </button>
      ))}
    </div>
  );
}

// 回答里的「引用 #42」：点开看网页原文摘录和链接（摘录只在界面上，不回到助手）
function CitationChip({ id }: { id: number }) {
  const [open, setOpen] = useState(false);
  const cite = useQuery({
    queryKey: ["citation", id],
    queryFn: () => Web.citation(id),
    enabled: open,
  });
  return (
    <span className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="num mx-0.5 rounded-md bg-fill px-1 text-xs leading-5 text-t2 outline-none hover:text-t1 focus-visible:outline-2 focus-visible:outline-t1"
      >
        {id}
      </button>
      {open && cite.data && (
        <span className="mt-2 block rounded-xl bg-fill px-4 py-3 whitespace-normal">
          <span className="block">{cite.data.excerpt}</span>
          <span className="mt-1 block truncate text-xs leading-4 text-t2">
            {cite.data.title || cite.data.url}
          </span>
        </span>
      )}
    </span>
  );
}
