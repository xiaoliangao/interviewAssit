// ⌘K 命令面板（UI-07，原型 r5/palette）：搜动作、岗位和页面，最后一行永远是「询问助手」。
// 动作和命令行的命令对应：立即备份 ↔ cv backup，导入岗位 CSV ↔ cv jobs import-csv。
// ↑↓ 选，↵ 执行，⌘↵ 直接问助手，Esc 关。面试护盾开着时没有「询问助手」（INT-16）。
import { useQuery } from "@tanstack/react-query";
import {
  Download,
  Globe,
  type LucideIcon,
  MessageCircle,
  RefreshCw,
  Search,
  Archive,
  Briefcase,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Browser, DataSettings, Jobs } from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { navFoot, navGroups, shortcutPages } from "./nav";
import { useShell } from "./shell-state";

type Item = {
  key: string;
  group: "动作" | "岗位" | "页面" | "助手";
  icon: LucideIcon;
  label: string;
  sub?: string;
  keys?: string[];
  run: () => void | Promise<unknown>;
};

const actions: { label: string; icon: LucideIcon; run: () => Promise<unknown> }[] = [
  { label: "立即采集岗位", icon: RefreshCw, run: () => Jobs.collectNow() },
  { label: "导入岗位 CSV", icon: Download, run: () => Jobs.importCSV() },
  { label: "立即备份", icon: Archive, run: () => DataSettings.backupNow() },
  { label: "打开浏览器", icon: Globe, run: () => Browser.show() },
];

export function CommandPalette({ onClose, shielded }: { onClose: () => void; shielded: boolean }) {
  const navigate = useNavigate();
  const shell = useShell();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const q = query.trim();
  const needle = q.toLowerCase();

  // 岗位按库里的搜索（和岗位页的搜索框同一个查询），只取前五个
  const [debounced, setDebounced] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 150);
    return () => clearTimeout(t);
  }, [q]);
  const jobs = useQuery({
    queryKey: ["palette", "jobs", debounced],
    queryFn: () => Jobs.list({ query: debounced }),
    enabled: debounced !== "",
    meta: { tables: ["jobs"] },
  });

  const items = useMemo(() => {
    const out: Item[] = [];
    const hit = (label: string) => needle === "" || label.toLowerCase().includes(needle);
    for (const a of actions) {
      if (hit(a.label)) out.push({ key: `a:${a.label}`, group: "动作", icon: a.icon, label: a.label, run: a.run });
    }
    if (q !== "") {
      for (const g of (jobs.data ?? []).slice(0, 5)) {
        const j = g.head;
        out.push({
          key: `j:${j.id}`,
          group: "岗位",
          icon: Briefcase,
          label: j.title,
          sub: [j.company, j.city].filter(Boolean).join(" · "),
          run: () => navigate(`/jobs/${j.id}`),
        });
      }
    }
    for (const p of [...navGroups.flat(), ...navFoot]) {
      if (!hit(p.label)) continue;
      const n = shortcutPages.findIndex((s) => s.path === p.path);
      out.push({
        key: `p:${p.path}`,
        group: "页面",
        icon: p.icon,
        label: p.label,
        keys: n >= 0 ? ["⌘", String(n + 1)] : p.path === "/settings" ? ["⌘", ","] : undefined,
        run: () => (p.window ? Browser.show() : navigate(p.path)),
      });
    }
    if (!shielded) {
      out.push({
        key: "ask",
        group: "助手",
        icon: MessageCircle,
        label: q ? `询问助手：${q}` : "询问助手",
        keys: ["⌘", "↵"],
        run: () => (q ? shell.ask(q) : shell.openPanel()),
      });
    }
    return out;
  }, [needle, q, jobs.data, shielded, navigate, shell]);

  useEffect(() => setActive(0), [needle]);
  useEffect(() => input.current?.focus(), []);

  const run = async (item: Item | undefined) => {
    if (!item) return;
    setError(undefined);
    try {
      await item.run();
      onClose();
    } catch (e) {
      setError(message(e));
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, items.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void run(e.metaKey ? items.find((it) => it.key === "ask") : items[active]);
    }
  };

  let group = "";
  return (
    <div className="fixed inset-0 z-40" onMouseDown={onClose}>
      <div className="absolute inset-0 bg-scrim" />
      <div
        role="dialog"
        aria-label="命令面板"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKey}
        className="panel-in absolute top-24 left-1/2 w-[560px] max-w-[calc(100%-32px)] -translate-x-1/2 rounded-2xl bg-raised p-2 shadow-[0_24px_64px_var(--shade),0_0_0_var(--hair)_var(--edge)]"
      >
        <div className="flex h-12 items-center gap-2 pr-3 pl-2">
          <Search className="size-5 flex-none stroke-[1.5] text-t2" />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索动作、岗位和页面"
            aria-label="搜索动作、岗位和页面"
            className="min-w-0 flex-1 bg-transparent text-lg leading-6 outline-none placeholder:text-t2"
          />
        </div>
        <div role="listbox" className="max-h-[420px] overflow-y-auto">
          {items.map((item, i) => {
            const head = item.group !== group ? item.group : "";
            group = item.group;
            return (
              <div key={item.key}>
                {head && <div className="px-3 pt-4 pb-2 text-xs leading-4 font-semibold text-t2">{head}</div>}
                <div
                  role="option"
                  aria-selected={i === active}
                  ref={(el) => {
                    if (i === active) el?.scrollIntoView({ block: "nearest" });
                  }}
                  onMouseMove={() => setActive(i)}
                  onClick={() => void run(item)}
                  className={
                    "grid h-10 cursor-default grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-2 rounded-[10px] pr-3 pl-2 " +
                    (i === active ? "bg-sel" : "")
                  }
                >
                  <item.icon className="size-[18px] justify-self-center stroke-[1.5] text-t2" />
                  <span className="truncate">
                    {item.label}
                    {item.sub && <span className="ml-2 text-t2">{item.sub}</span>}
                  </span>
                  {item.keys ? <Keys keys={item.keys} /> : i === active ? <Keys keys={["↵"]} /> : <span />}
                </div>
              </div>
            );
          })}
        </div>
        {error && <div className="px-3 pt-2 pb-1 text-seal">{error}</div>}
      </div>
    </div>
  );
}

function Keys({ keys }: { keys: string[] }): ReactNode {
  return (
    <span className="inline-flex gap-1">
      {keys.map((k) => (
        <b key={k} className="grid h-5 min-w-5 place-items-center rounded bg-fill px-1 text-xs leading-4 font-medium text-t2">
          {k}
        </b>
      ))}
    </span>
  );
}
