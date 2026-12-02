// 从选项表里选（12-02 加，照 BOSS 直聘的选法）：目标页的城市、行业、公司规模、硬性排除，方向名称的职位类别。
// 字段同输入框：选中的用顿号连起来，没选显示占位。点开是浮层：顶上搜索；分组的选项左边一列大类、右边一片细项，
// 职位多一层（大类、小类、职位三列）。多选点一下勾上或去掉，单选点一下就定。
// 允许自填时，搜索框里打的字没有对应选项，回车或点「添加」就加进去；不在表里的已选值照样显示、能去掉。
import { Check, ChevronRight, Search, X } from "lucide-react";
import { Popover } from "radix-ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type OptionGroup = { name: string; items: string[] };
export type OptionTree = { name: string; groups: OptionGroup[] };
export type Options = string[] | OptionGroup[] | OptionTree[];

type Node = { name: string; children?: Node[] };
type Leaf = { name: string; path: string };

function toNodes(options: Options): Node[] {
  return options.map((o): Node => {
    if (typeof o === "string") return { name: o };
    if ("items" in o) return { name: o.name, children: o.items.map((name) => ({ name })) };
    return {
      name: o.name,
      children: o.groups.map((g) => ({ name: g.name, children: g.items.map((name) => ({ name })) })),
    };
  });
}

function leaves(nodes: Node[], path: string[] = []): Leaf[] {
  return nodes.flatMap((n) =>
    n.children ? leaves(n.children, [...path, n.name]) : [{ name: n.name, path: path.join(" · ") }],
  );
}

function depth(nodes: Node[]): number {
  return nodes[0]?.children ? 1 + depth(nodes[0].children) : 1;
}

function count(n: Node, picked: Set<string>): number {
  return n.children ? n.children.reduce((s, c) => s + count(c, picked), 0) : picked.has(n.name) ? 1 : 0;
}

export function OptionPicker({
  value,
  onChange,
  options,
  multiple = true,
  custom = false,
  placeholder = "—",
  className,
  trigger,
  "aria-label": label,
}: {
  value: string[];
  onChange: (value: string[]) => void;
  options: Options;
  multiple?: boolean;
  custom?: boolean;
  placeholder?: string;
  className?: string;
  trigger?: ReactNode;
  "aria-label"?: string;
}) {
  const [open, setOpen] = useState(false);
  const nodes = useMemo(() => toNodes(options), [options]);
  const levels = depth(nodes);
  const width = levels === 1 ? "w-80" : levels === 2 ? "w-[520px]" : "w-[660px]";

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        {trigger ?? (
          <button
            type="button"
            aria-label={label}
            className={cn(
              "flex h-8 w-full min-w-0 items-center rounded-md bg-fill px-2.5 text-left text-sm leading-5 text-t1 outline-none transition-colors duration-120 ease-ui hover:bg-fill-hover",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
              open && "bg-fill-hover",
              className,
            )}
          >
            {value.length > 0 ? (
              <span className="truncate">{value.join("、")}</span>
            ) : (
              <span className="text-t2">{placeholder}</span>
            )}
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={16}
          className={cn(
            "z-50 max-w-[calc(100vw-32px)] rounded-xl bg-raised p-3 text-sm text-t1 shadow-[0_8px_24px_var(--shade),0_0_0_var(--hair)_var(--edge)] outline-none",
            width,
          )}
        >
          <Panel
            nodes={nodes}
            levels={levels}
            value={value}
            multiple={multiple}
            custom={custom}
            label={label}
            onChange={(next) => {
              onChange(next);
              if (!multiple) setOpen(false);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Panel({
  nodes,
  levels,
  value,
  multiple,
  custom,
  label,
  onChange,
}: {
  nodes: Node[];
  levels: number;
  value: string[];
  multiple: boolean;
  custom: boolean;
  label?: string;
  onChange: (value: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  // 打开时停在第一个已选项所在的大类，没选就是第一类
  const all = useMemo(() => leaves(nodes), [nodes]);
  const [path, setPath] = useState<string[]>(() => {
    const hit = all.find((l) => value.includes(l.name));
    return hit && hit.path ? hit.path.split(" · ") : nodes[0]?.children ? [nodes[0].name] : [];
  });
  const picked = new Set(value);
  const q = query.trim();
  const needle = q.toLowerCase();
  const matches = q ? all.filter((l) => l.name.toLowerCase().includes(needle)).slice(0, 60) : [];
  const exact = all.some((l) => l.name === q) || picked.has(q);

  // 只在刚打开时把已选的那一类滚到眼前；之后你自己滚，不再拉回去
  const opening = useRef(true);
  useEffect(() => {
    opening.current = false;
  }, []);
  // 连点几下时按最新的已选算，不让后一下覆盖前一下
  const latest = useRef(value);
  latest.current = value;
  const toggle = (name: string) => {
    if (!multiple) return onChange([name]);
    const now = latest.current;
    const next = now.includes(name) ? now.filter((v) => v !== name) : [...now, name];
    latest.current = next;
    onChange(next);
  };
  const add = () => {
    if (!q) return;
    if (!exact && custom) toggle(q);
    else if (matches[0]) toggle(matches[0].name);
    setQuery("");
  };

  // 每一列：第 0 列是大类；选了大类，下一列是它的小类……最后一列是可选的叶子
  const columns: Node[][] = [nodes];
  for (let i = 0; i < levels - 1; i++) {
    const next = columns[i]!.find((n) => n.name === path[i]) ?? columns[i]![0];
    columns.push(next?.children ?? []);
  }
  const groupCols = columns.slice(0, -1);
  const items = columns[columns.length - 1]!;
  const extra = value.filter((v) => !all.some((l) => l.name === v));

  return (
    <div className="flex flex-col gap-3">
      <label className="flex h-8 items-center gap-2 rounded-md bg-fill px-2.5">
        <Search className="size-4 flex-none stroke-[1.5] text-t2" />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add();
            }
          }}
          placeholder={custom ? "搜索，或输入后回车添加" : "搜索"}
          aria-label={label ? `搜索${label}` : "搜索"}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-t2"
        />
      </label>

      {multiple && value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((v) => (
            <span key={v} className="inline-flex h-7 items-center gap-1 rounded-md bg-t1 pr-1 pl-2.5 text-on-ink">
              {v}
              <button
                type="button"
                aria-label={`去掉${v}`}
                onClick={() => toggle(v)}
                className="grid size-5 place-items-center rounded opacity-70 hover:opacity-100"
              >
                <X className="size-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}

      {q ? (
        <div role="listbox" aria-multiselectable={multiple} className="-mx-1 max-h-80 overflow-y-auto">
          {matches.map((l) => (
            <Row key={l.path + l.name} on={picked.has(l.name)} onClick={() => toggle(l.name)}>
              {l.name}
              {l.path && <span className="ml-2 text-t2">{l.path}</span>}
            </Row>
          ))}
          {custom && !exact && (
            <Row on={false} onClick={add}>
              添加「{q}」
            </Row>
          )}
          {matches.length === 0 && !custom && <div className="px-2 py-1.5 text-t2">没有「{q}」</div>}
        </div>
      ) : (
        <div className="flex h-80 min-h-0 gap-2">
          {groupCols.map((col, i) => (
            <div
              key={i}
              className={cn("-ml-1 flex-none overflow-y-auto", levels === 2 ? "w-44" : i === 0 ? "w-36" : "w-40")}
            >
              {col.map((n) => {
                const n2 = count(n, picked);
                const active = (path[i] ?? columns[i]![0]?.name) === n.name;
                return (
                  <button
                    key={n.name}
                    type="button"
                    // 打开时已选的那一类滚到眼前
                    ref={active && opening.current ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                    onClick={() => setPath([...path.slice(0, i), n.name])}
                    title={n.name}
                    className={cn(
                      "grid h-8 w-full grid-cols-[minmax(0,1fr)_auto_16px] items-center gap-1 rounded-md px-2 text-left",
                      active ? "bg-sel" : "hover:bg-hover",
                    )}
                  >
                    <span className="truncate">{n.name}</span>
                    <span className="num text-xs text-t2">{n2 > 0 ? n2 : ""}</span>
                    <ChevronRight className="size-3.5 text-t2" />
                  </button>
                );
              })}
            </div>
          ))}
          <div role="listbox" aria-multiselectable={multiple} className="min-w-0 flex-1 overflow-y-auto">
            <div className="flex flex-wrap content-start gap-1.5">
              {items.map((n) => {
                const on = picked.has(n.name);
                return (
                  <button
                    key={n.name}
                    type="button"
                    role="option"
                    aria-selected={on}
                    onClick={() => toggle(n.name)}
                    className={cn(
                      "h-7 rounded-md px-2.5 transition-colors duration-120 ease-ui",
                      on ? "bg-t1 text-on-ink" : "bg-fill hover:bg-fill-hover",
                    )}
                  >
                    {n.name}
                  </button>
                );
              })}
              {levels === 1 &&
                extra.map((v) => (
                  <button
                    key={v}
                    type="button"
                    role="option"
                    aria-selected
                    onClick={() => toggle(v)}
                    className="h-7 rounded-md bg-t1 px-2.5 text-on-ink"
                  >
                    {v}
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      {multiple && value.length > 0 && (
        <div className="flex justify-end">
          <Button variant="text" onClick={() => onChange([])}>
            清除
          </Button>
        </div>
      )}
    </div>
  );
}

function Row({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={on}
      onClick={onClick}
      className="grid h-8 w-full grid-cols-[minmax(0,1fr)_16px] items-center gap-2 rounded-md px-2 text-left hover:bg-hover"
    >
      <span className="truncate">{children}</span>
      {on && <Check className="size-4" />}
    </button>
  );
}
