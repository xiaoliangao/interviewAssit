// 导入界面（SET-02，原型 r5-onboarding）：左边原文，右边切出来的条目，每条都是原文照抄。
// 指到哪条，左边对应的句子加深并滚到眼前；勾掉的不入库。登记候选（姓名、手机、学校……）列在条目下面，
// 只显示打码后的值，原值留在本机。第一次打开的「经历」一步和资料页里的导入共用这一个组件。
// 12-02：原文里认不出姓名时后端不发给模型（needs_name），这里就地填姓名，存进登记后用占位符换掉再切分。
// 12-02：其他原因切分失败（如模型连接中断），显示真实原因，可用原文「重试」，不必放弃后重选文件。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ConfirmButton } from "@/components/confirm-button";
import { GroupLabel } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { type ImportView, Intake } from "@/mygo";
import { message, useCatalog } from "./catalog";

const kindLabel: Record<string, string> = {
  work: "实习",
  project: "项目",
  award: "获奖",
  education: "教育",
};

type Item = {
  ref: string;
  // 同一段经历的其他条目全勾掉时，经历本身也跟着勾掉
  parent?: string;
  title: string;
  quote: string;
  side: string;
  span?: { start: number; end: number };
  skip: boolean;
};

export function ImportReview({
  id,
  onDone,
  onLater,
  head,
}: {
  id: number;
  onDone: () => void;
  onLater: () => void;
  // 第一次打开时，右栏顶上没有工具栏，标题前面不需要别的东西；资料页里放「返回」
  head?: ReactNode;
}) {
  const client = useQueryClient();
  const catalog = useCatalog();
  const view = useQuery({
    queryKey: ["imports", id],
    queryFn: () => Intake.get(id),
    meta: { tables: ["imports"] },
  });
  const [cur, setCur] = useState<string>();
  // 勾选先改界面，再写草稿；写失败就退回去
  const [local, setLocal] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [name, setName] = useState("");
  const v = view.data;

  const labels = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of catalog?.registry_fields ?? []) m.set(f.key, f.label);
    return m;
  }, [catalog]);

  const { claims, fields } = useMemo(
    () => split(v, labels, local),
    [v, labels, local],
  );
  const picked = claims.filter((c) => !c.skip).length;

  const toggle = async (item: Item) => {
    const next = !item.skip;
    const edits: { ref: string; skip: boolean }[] = [
      { ref: item.ref, skip: next },
    ];
    if (item.parent) {
      const siblings = claims.filter((c) => c.parent === item.parent);
      const allSkipped = siblings.every((c) =>
        c.ref === item.ref ? next : c.skip,
      );
      edits.push({ ref: item.parent, skip: allSkipped });
    }
    setLocal((l) => ({
      ...l,
      ...Object.fromEntries(edits.map((e) => [e.ref, e.skip])),
    }));
    try {
      await Intake.update(id, edits);
    } catch (e) {
      setLocal((l) => {
        const r = { ...l };
        for (const e of edits) delete r[e.ref];
        return r;
      });
      setError(message(e));
    }
  };

  const run = async (fn: () => Promise<unknown>, after: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["imports"] });
      after();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const current = [...claims, ...fields].find((i) => i.ref === cur);

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_480px] max-[960px]:grid-cols-[minmax(0,1fr)_400px]">
      <Original
        text={v?.text ?? ""}
        items={[...claims, ...fields]}
        cur={current}
      />
      <div className="flex min-h-0 flex-col px-8 pt-2 pb-6">
        {head}
        <h1 className="m-0 text-lg leading-6 font-semibold">
          {!v
            ? "正在读取"
            : v.status === "reading"
              ? "正在切分"
              : v.status === "failed"
                ? v.needs_name
                  ? "先填姓名"
                  : "未能读取"
                : `从${v.kind === "paste" ? "文字" : v.kind === "chat" ? "对话" : "简历"}中提取 ${claims.length} 条经历`}
        </h1>
        <div className="mt-1 text-t2">
          {[v?.title, v?.status === "draft" && "保留原文，未作改写"]
            .filter(Boolean)
            .join(" · ")}
        </div>
        {v?.status === "failed" && <p className="mt-6 mb-0">{v.error}</p>}
        {v?.status === "failed" && v.needs_name && (
          <form
            className="mt-4 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                () => Intake.continueWithName(id, name.trim()),
                () => {
                  setName("");
                  void client.invalidateQueries({ queryKey: ["registry"] });
                },
              );
            }}
          >
            <Input
              autoFocus
              aria-label="姓名"
              placeholder="姓名"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-48"
            />
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !name.trim()}
            >
              继续
            </Button>
          </form>
        )}

        <div className="-mx-3 mt-6 min-h-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-1">
            {claims.map((c) => (
              <ItemRow
                key={c.ref}
                item={c}
                cur={c.ref === cur}
                onHover={setCur}
                onToggle={toggle}
              />
            ))}
          </div>
          {fields.length > 0 && (
            <>
              <GroupLabel>登记</GroupLabel>
              <div className="flex flex-col gap-1">
                {fields.map((f) => (
                  <ItemRow
                    key={f.ref}
                    item={f}
                    cur={f.ref === cur}
                    onHover={setCur}
                    onToggle={toggle}
                  />
                ))}
              </div>
            </>
          )}
          {v?.status === "draft" && v.dropped > 0 && (
            <div className="mt-6 px-3 text-t2">
              另有 {v.dropped} 条与原文不符，已舍弃
            </div>
          )}
        </div>

        {error && <p className="mt-4 mb-0">{error}</p>}
        <div className="mt-4 flex flex-none items-center justify-end gap-2">
          {v && v.status !== "reading" && (
            <ConfirmButton
              label="放弃"
              armedLabel="确认放弃"
              variant="text"
              disabled={busy}
              onConfirm={() => run(() => Intake.discard(id), onDone)}
            />
          )}
          <span className="mr-auto" />
          <Button variant="text" disabled={busy} onClick={onLater}>
            稍后处理
          </Button>
          {v?.status === "draft" && (
            <Button
              variant="primary"
              disabled={busy || (picked === 0 && fields.every((f) => f.skip))}
              onClick={() => run(() => Intake.confirm(id), onDone)}
            >
              {picked > 0 ? `确认 ${picked} 条` : "确认"}
            </Button>
          )}
          {v?.status === "failed" && !v.needs_name && (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => run(() => Intake.retry(id), () => {})}
            >
              重试
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function split(
  v: ImportView | undefined,
  labels: Map<string, string>,
  local: Record<string, boolean>,
) {
  const claims: Item[] = [];
  const fields: Item[] = [];
  if (!v) return { claims, fields };
  for (const x of v.draft.experiences ?? []) {
    const side = x.org || kindLabel[x.kind] || "";
    const xSkip = local[x.ref] ?? x.skip;
    for (const c of x.claims ?? []) {
      claims.push({
        ref: c.ref,
        parent: x.ref,
        title: c.label || x.title,
        quote: c.text,
        side,
        span: c.span ?? undefined,
        skip: local[c.ref] ?? (c.skip || xSkip),
      });
    }
  }
  for (const f of v.draft.registry ?? []) {
    fields.push({
      ref: f.ref,
      title: labels.get(f.key.replace(/^edu\[\d+\]/, "edu[]")) ?? f.key,
      quote: f.display,
      side: "",
      span: f.span ?? undefined,
      skip: local[f.ref] ?? f.skip,
    });
  }
  return { claims, fields };
}

function ItemRow({
  item,
  cur,
  onHover,
  onToggle,
}: {
  item: Item;
  cur: boolean;
  onHover: (ref: string | undefined) => void;
  onToggle: (item: Item) => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={!item.skip}
      onMouseEnter={() => onHover(item.ref)}
      onFocus={() => onHover(item.ref)}
      onClick={() => onToggle(item)}
      className={cn(
        "grid w-full grid-cols-[24px_minmax(0,1fr)_auto] items-start gap-x-3 rounded-xl px-3 py-2.5 text-left outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
        cur ? "bg-sel" : "hover:bg-hover",
      )}
    >
      <span
        className={cn(
          "mt-0.5 grid size-4 place-items-center rounded",
          item.skip
            ? "shadow-[inset_0_0_0_1px_var(--scroll)]"
            : "bg-t1 text-on-ink",
        )}
      >
        {!item.skip && <Check className="size-3 stroke-[2.5]" />}
      </span>
      <span className="min-w-0">
        <span className="block font-medium">{item.title}</span>
        <span className="block truncate text-t2">{item.quote}</span>
      </span>
      {item.side && <span className="font-mono text-t2">{item.side}</span>}
    </button>
  );
}

// 原文：按切出来的位置分段，切出的句子浅灰底，指着的那句加深并滚到眼前。位置是 UTF-16 下标，和 JS 字符串一致。
function Original({
  text,
  items,
  cur,
}: {
  text: string;
  items: Item[];
  cur?: Item;
}) {
  const mark = useRef<HTMLElement>(null);
  useEffect(() => {
    mark.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [cur?.ref]);
  const parts = useMemo(() => {
    const spans = items
      .filter(
        (i) => i.span && i.span.end > i.span.start && i.span.end <= text.length,
      )
      .sort((a, b) => a.span!.start - b.span!.start);
    const out: { text: string; item?: Item }[] = [];
    let at = 0;
    for (const i of spans) {
      const { start, end } = i.span!;
      if (start < at) continue;
      if (start > at) out.push({ text: text.slice(at, start) });
      out.push({ text: text.slice(start, end), item: i });
      at = end;
    }
    if (at < text.length) out.push({ text: text.slice(at) });
    return out;
  }, [text, items]);

  return (
    <div className="min-h-0 overflow-y-auto bg-fill px-8 pt-4 pb-8">
      <div className="mx-auto min-h-[620px] max-w-[560px] rounded bg-bg px-9 py-8 text-xs leading-5 whitespace-pre-wrap shadow-[0_0_0_var(--hair)_var(--edge),0_1px_2px_var(--shade)]">
        {parts.map((p, n) =>
          p.item ? (
            <mark
              key={n}
              ref={p.item.ref === cur?.ref ? mark : undefined}
              className={cn(
                "rounded-sm text-t1 transition-colors duration-120 ease-ui",
                p.item.ref === cur?.ref
                  ? "bg-mark"
                  : p.item.skip || !p.item.parent // 登记候选（姓名、手机……）只在指着时加深
                    ? "bg-transparent"
                    : "bg-sel",
              )}
            >
              {p.text}
            </mark>
          ) : (
            <span key={n}>{p.text}</span>
          ),
        )}
      </div>
    </div>
  );
}
