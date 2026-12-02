// 浏览器窗口里 App 自己的那一层（原型 r4-browser、r10-fill-capsule）：左边站点列表、上面地址栏、右边填表面板。
// 中间的站点页面是另一个网页视图（各自的会话，H 的 internal/browser），按这里报上去的位置盖在「站点位置」上。
// 这一层看不到站点页面里的任何内容；复制模式的真实值也不到这里，只有打码后的显示值。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ClipboardList,
  Globe,
  PanelLeft,
  RotateCw,
  X,
} from "lucide-react";
import {
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  Browser,
  Apply,
  events,
  Jobs,
  type State as BrowserState,
  type Site,
} from "@/mygo";
import { ApplyPanel } from "./ApplyPanel";
import { CopyPanel } from "./CopyPanel";

const PANEL_KEY = "cv.browser.panel";
const RAIL_KEY = "cv.browser.rail";

export function BrowserWindow() {
  const client = useQueryClient();
  const sites = useQuery({
    queryKey: ["browser", "sites"],
    queryFn: () => Browser.sites(),
    meta: { tables: ["settings"] },
  });
  const [state, setState] = useState<BrowserState>();
  const [panel, setPanel] = useState(
    () => localStorage.getItem(PANEL_KEY) === "1",
  );

  useEffect(() => {
    void Browser.state().then(setState);
    return events.browserState.on((s) => {
      setState(s);
      void client.invalidateQueries({ queryKey: ["browser", "sites"] });
    });
  }, [client]);

  // 站点列表可以收成一列图标（56），记在本机
  const [rail, setRail] = useState(
    () => localStorage.getItem(RAIL_KEY) === "1",
  );
  const toggleRail = () =>
    setRail((v) => {
      localStorage.setItem(RAIL_KEY, v ? "0" : "1");
      return !v;
    });
  const railButton = (
    <Button
      variant="icon"
      className={cn("no-drag", !rail && "ml-[72px]")}
      aria-label={rail ? "显示站点列表" : "收起站点列表"}
      title={rail ? "显示站点列表" : "收起站点列表"}
      onClick={toggleRail}
    >
      <PanelLeft />
    </Button>
  );

  const togglePanel = () =>
    setPanel((v) => {
      localStorage.setItem(PANEL_KEY, v ? "0" : "1");
      return !v;
    });

  // ⌘[ ⌘] 后退前进，⌘R 重新加载，⌘L 到地址栏
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!e.metaKey || e.altKey || e.ctrlKey) return;
      const act = {
        "[": Browser.back,
        "]": Browser.forward,
        r: Browser.reload,
      }[e.key];
      if (act) {
        e.preventDefault();
        void act();
      } else if (e.key === "l") {
        e.preventDefault();
        document
          .querySelector<HTMLInputElement>('input[aria-label="地址"]')
          ?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const list = sites.data ?? [];
  const current = list.find((s) => s.id === state?.site_id);
  // 这一页是网申（网申助手打开的）：右边面板换成网申进度，自动展开；收起只收这一份
  const apply = useQuery({
    queryKey: ["browser", "apply", state?.url],
    queryFn: () => Apply.current(),
    meta: { tables: ["settings", "applications"] },
    refetchInterval: 1500,
  }).data;
  const [hidden, setHidden] = useState<number>();
  const showPanel = apply && apply.application_id !== hidden ? true : panel;

  // 「常规浏览」固定在最下面，其余（BOSS 和各家网申平台）在上面
  const fixed = list.filter((s) => s.session === "normal");
  const others = list.filter((s) => s.session !== "normal");

  return (
    <div
      className="relative isolate grid h-full"
      style={{
        gridTemplateColumns: `${rail ? 56 : 240}px minmax(0, 1fr)${showPanel ? " 320px" : ""}`,
      }}
    >
      {/* 站点列表、工具栏、面板和网页四周是同一层底（12-01 改）：没选主题色时透出系统材质，选了就是主题色；
          只有站点页面是一张卡片 */}
      <div
        aria-hidden
        className="theme-field pointer-events-none absolute inset-0 -z-10"
      >
        <div className="theme-grain absolute inset-0" />
      </div>
      <aside
        className={cn(
          "flex h-full min-w-0 flex-col bg-bg-side",
          rail ? "px-2 pb-3" : "px-3 pb-3",
        )}
      >
        {/* 顶上一行是窗口按钮；展开时「收起站点列表」在窗口按钮右边，收起后挪到工具栏最左 */}
        <div className="drag flex h-14 flex-none items-center">
          {!rail && railButton}
        </div>
        <nav className="flex flex-col gap-1">
          {others.map((s) => (
            <SiteRow
              key={s.id}
              site={s}
              rail={rail}
              active={s.id === state?.site_id}
            />
          ))}
        </nav>
        <nav className="mt-auto flex flex-col gap-1">
          {fixed.map((s) => (
            <SiteRow
              key={s.id}
              site={s}
              rail={rail}
              active={s.id === state?.site_id}
            />
          ))}
        </nav>
      </aside>
      <main className="flex min-w-0 flex-col px-3 pb-3">
        <div
          className={cn(
            "drag flex h-14 flex-none items-center gap-1",
            rail && "pl-4",
          )}
        >
          {rail && railButton}
          <Button
            variant="icon"
            className="no-drag"
            aria-label="后退"
            disabled={!state?.can_back}
            onClick={() => Browser.back()}
          >
            <ArrowLeft />
          </Button>
          <Button
            variant="icon"
            className="no-drag"
            aria-label="前进"
            disabled={!state?.can_forward}
            onClick={() => Browser.forward()}
          >
            <ArrowRight />
          </Button>
          <AddressBar state={state} siteTitle={current?.title} />
          <SaveJob state={state} />
          <Button
            variant="icon"
            className="no-drag"
            aria-label={state?.loading ? "停止" : "重新加载"}
            disabled={!state?.site_id}
            onClick={() => (state?.loading ? Browser.stop() : Browser.reload())}
          >
            {state?.loading ? <X /> : <RotateCw />}
          </Button>
          <Button
            variant="icon"
            className="no-drag"
            aria-label="复制资料"
            aria-pressed={panel}
            onClick={togglePanel}
          >
            <ClipboardList />
          </Button>
        </div>
        <Slot />
      </main>
      {showPanel &&
        (apply && apply.mode !== "copy" ? (
          <ApplyPanel panel={apply} onClose={() => setHidden(apply.application_id)} />
        ) : (
          <CopyPanel
            title={apply ? [apply.company, apply.title].filter(Boolean).join(" · ") : current?.title}
            onClose={apply ? () => setHidden(apply.application_id) : togglePanel}
            onSubmitted={apply ? () => void Apply.markSubmitted(apply.application_id) : undefined}
          />
        ))}
    </div>
  );
}

// 12-02：非固定站点（BOSS 和常规浏览以外）悬停时右边出现 ×，只移除入口和标签页；登录存在会话里，不受影响
function SiteRow({
  site,
  active,
  rail,
}: {
  site: Site;
  active: boolean;
  rail: boolean;
}) {
  const client = useQueryClient();
  const closable = !site.fixed && !rail;
  const row = (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      aria-label={rail ? site.title : undefined}
      title={rail ? site.title : undefined}
      onClick={() => Browser.open(site.id)}
      className={cn(
        "no-drag flex h-9 w-full items-center gap-2 rounded-md text-left outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
        rail ? "justify-center" : closable ? "pr-8 pl-1.5" : "px-1.5",
        active ? "bg-sel font-medium" : "hover:bg-hover group-hover:bg-hover",
      )}
    >
      {site.session === "normal" ? (
        // 展开和收起都用地球（12-01 改：原来展开时只留空位，像少了图标）
        <span className="grid size-5 flex-none place-items-center">
          <Globe className="size-[18px] text-t2" strokeWidth={1.5} />
        </span>
      ) : (
        <span className="grid size-5 flex-none place-items-center rounded-[5px] bg-raised text-[11px] leading-none font-semibold shadow-[0_0_0_var(--hair)_var(--edge)]">
          {site.title.slice(0, 1)}
        </span>
      )}
      {!rail && <span className="min-w-0 truncate">{site.title}</span>}
    </button>
  );
  if (!closable) return row;
  return (
    <div className="group relative">
      {row}
      <button
        type="button"
        aria-label={`关闭${site.title}`}
        title="关闭入口（登录状态保留）"
        onClick={() =>
          void Browser.removeSite(site.id).then(() =>
            client.invalidateQueries({ queryKey: ["browser", "sites"] }),
          )
        }
        className="no-drag absolute top-1/2 right-1 grid size-6 -translate-y-1/2 place-items-center rounded-md text-t2 opacity-0 outline-none transition-opacity duration-120 ease-ui group-hover:opacity-100 hover:bg-hover hover:text-t1 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-t1"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

// 地址栏：平时显示「站点 · 页面标题」，点进去是地址，回车打开；不像网址的按设置里的搜索引擎搜
function AddressBar({
  state,
  siteTitle,
}: {
  state?: BrowserState;
  siteTitle?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const shown = state?.site_id
    ? [siteTitle, state.title].filter(Boolean).join(" · ")
    : "";

  const onKey = async (e: KeyboardEvent<HTMLInputElement>) => {
    // 事件处理完 React 会清掉 currentTarget，await 之后要用先存下的输入框
    const input = e.currentTarget;
    if (e.key === "Escape") {
      input.blur();
      return;
    }
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !text.trim()) return;
    setError(undefined);
    try {
      await Browser.navigate(text.trim());
      input.blur();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="no-drag relative mx-1 h-8 min-w-0 flex-1">
      <input
        aria-label="地址"
        value={editing ? text : shown}
        placeholder="搜索或输入网址"
        onFocus={(e) => {
          setEditing(true);
          setText(state?.url ?? "");
          requestAnimationFrame(() => e.target.select());
        }}
        onBlur={() => {
          setEditing(false);
          setError(undefined);
        }}
        onChange={(e) => {
          setText(e.target.value);
          setError(undefined);
        }}
        onKeyDown={onKey}
        className={cn(
          "h-8 w-full rounded-lg bg-fill px-3 text-center text-t2 outline-none placeholder:text-t2 focus:text-left focus:text-t1 focus-visible:outline-2 focus-visible:outline-t1",
          error && "text-seal",
        )}
      />
      {error && editing && (
        <p className="absolute top-9 right-0 left-0 m-0 text-center text-xs text-seal">
          {error}
        </p>
      )}
    </div>
  );
}

// 站点页面盖在这一格上：把这一格在窗口里的位置（CSS 像素）报给后端，窗口变大变小、面板开合时跟着报
function Slot() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let last = "";
    const report = () => {
      const r = el.getBoundingClientRect();
      const rect = {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
      const key = JSON.stringify(rect);
      if (key === last) return;
      last = key;
      void Browser.setSlot(rect);
    };
    const observer = new ResizeObserver(report);
    observer.observe(el);
    window.addEventListener("resize", report);
    report();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", report);
    };
  }, []);
  return (
    <div
      ref={ref}
      className="min-h-0 flex-1 rounded-xl bg-bg shadow-[0_0_0_var(--hair)_var(--edge)]"
    />
  );
}

// 「收进岗位库」（JOB-20）：当前页是岗位详情时才出现；读页面只读，不点任何按钮。收进后点一下在主窗口打开这个岗位。
function SaveJob({ state }: { state?: BrowserState }) {
  const url = state?.url ?? "";
  const ready = !!url && !state?.loading;
  const isJob = useQuery({
    queryKey: ["browser", "job-page", url],
    queryFn: () => Jobs.pageIsJob(),
    enabled: ready,
  });
  const [saved, setSaved] = useState<{ url: string; id: number }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => setError(undefined), [url]);
  if (!ready || !isJob.data) return null;
  const id = saved?.url === url ? saved.id : undefined;
  if (id)
    return (
      <Button
        variant="text"
        className="no-drag flex-none gap-1"
        onClick={() => Jobs.showJob(id)}
      >
        <Check className="size-4 stroke-[1.5]" />
        已收进
      </Button>
    );
  return (
    <Button
      variant="secondary"
      className="no-drag flex-none"
      disabled={busy}
      title={error}
      onClick={async () => {
        setBusy(true);
        setError(undefined);
        try {
          setSaved({ url, id: await Jobs.saveCurrentPage() });
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? "收进中" : error ? "未能读取，重试" : "收进岗位库"}
    </Button>
  );
}
