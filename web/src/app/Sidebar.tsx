import { Check, ChevronsUpDown, PanelLeft, Plus } from "lucide-react";
import { NavLink, useNavigate } from "react-router";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ResizeHandle } from "@/components/resize-handle";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Browser, Profile } from "@/mygo";
import { jobTypeLabel } from "@/pages/profile/catalog";
import { useTargets } from "@/pages/profile/Target";
import { useBackground } from "./background";
import { type NavItem, navFoot, navGroups } from "./nav";
import { useShell } from "./shell-state";

const itemClass = (active: boolean) =>
  cn(
    "no-drag flex h-9 w-full items-center gap-2 rounded-md pr-2 pl-1 text-left text-t1 no-underline outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
    active ? "bg-sel font-medium" : "hover:bg-hover",
  );

function Link({
  item,
  count,
  owed,
}: {
  item: NavItem;
  count?: number;
  owed?: boolean;
}) {
  const shell = useShell();
  // 临时盖在内容上的侧栏，选完一项就收回；钉住的侧栏不动
  const close = shell.closeSidebarOverlay;
  const Icon = item.icon;
  const body = (
    <>
      <span className="grid size-6 place-items-center text-t2">
        <Icon className="size-[18px] stroke-[1.5]" />
      </span>
      {item.label}
      {count !== undefined && (
        <span
          className={cn(
            "num ml-auto text-xs leading-4",
            owed ? "text-seal" : "text-t2",
          )}
        >
          {count}
        </span>
      )}
    </>
  );
  if (item.window)
    return (
      <button
        type="button"
        className={itemClass(false)}
        onClick={() => {
          close();
          void Browser.show();
        }}
      >
        {body}
      </button>
    );
  return (
    <NavLink
      to={item.path}
      onClick={close}
      className={({ isActive }) => itemClass(isActive)}
    >
      {body}
    </NavLink>
  );
}

export function Sidebar({ overlay }: { overlay?: boolean }) {
  const shell = useShell();
  return (
    <aside
      className={cn(
        "flex h-full flex-col p-3",
        overlay
          ? "absolute inset-y-0 left-0 z-20 bg-raised shadow-[0_16px_40px_var(--shade),0_0_0_var(--hair)_var(--edge)]"
          : "relative bg-bg-side field:shadow-[inset_-1px_0_0_var(--divider)]",
      )}
      style={overlay ? { width: shell.widths.sidebar } : undefined}
    >
      {!overlay && (
        <ResizeHandle pane="sidebar" edge="right" label="调整侧栏宽度" />
      )}
      {/* 窗口按钮压在这一行上；右边是收起 / 钉住侧栏，和侧栏收起后列表工具栏里那个按钮在同一个位置 */}
      <div className="drag flex h-8 flex-none items-center">
        <Button
          variant="icon"
          className="no-drag ml-[72px]"
          aria-label="隐藏侧栏"
          title="隐藏侧栏"
          onClick={shell.toggleSidebar}
        >
          <PanelLeft />
        </Button>
      </div>
      <Directions />
      {navGroups.map((group, i) => (
        <nav key={i} className={cn("flex flex-col gap-1", i > 0 && "mt-4")}>
          {group.map((item) => (
            <Link key={item.path} item={item} />
          ))}
        </nav>
      ))}
      <nav className="mt-auto flex flex-col gap-1">
        <Offline />
        {navFoot.map((item) => (
          <Link key={item.path} item={item} />
        ))}
      </nav>
    </aside>
  );
}

// 侧栏顶上切换求职方向（SET-06，原型 r8-profile-target）：⌃1、⌃2 按创建顺序切（快捷键在 Shell 里）
function Directions() {
  const navigate = useNavigate();
  const shell = useShell();
  const { targets, current } = useTargets();
  const cur = targets.find((t) => t.id === current);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="no-drag mt-4 mb-2 flex h-8 max-w-full items-center gap-1 self-start rounded-md px-2 font-semibold outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-t1">
        <span className="truncate">{cur?.name ?? "未设定方向"}</span>
        <ChevronsUpDown className="size-3.5 flex-none stroke-[1.5] text-t2" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {targets.map((t, i) => (
          <DropdownMenuItem
            key={t.id}
            onSelect={() => void Profile.setCurrentTarget(t.id)}
          >
            <span className="grid size-5 place-items-center">
              {t.id === current && <Check className="size-4 stroke-[1.5]" />}
            </span>
            <span className="truncate">
              {t.name} · {jobTypeLabel[t.job_type] ?? t.job_type}
            </span>
            {i < 9 && <DropdownMenuShortcut>⌃{i + 1}</DropdownMenuShortcut>}
          </DropdownMenuItem>
        ))}
        {targets.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem
          onSelect={() => {
            shell.closeSidebarOverlay();
            navigate("/profile/target/new");
          }}
        >
          <span className="grid size-5 place-items-center">
            <Plus className="size-4 stroke-[1.5]" />
          </span>
          新建方向
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// 侧栏收起后的图标列（56）：每项只有图标，悬停显示名称；要你处理的项右上角一个朱红点。
// 顶上一行是窗口按钮（会伸到右边的工具栏上），「显示侧栏」在列表工具栏最左边。
export function Rail() {
  const status = useBackground();
  return (
    <aside className="flex h-full flex-col items-center bg-bg-side px-2 pb-3 field:shadow-[inset_-1px_0_0_var(--divider)]">
      {/* 顶上这条和列表栏同底：窗口按钮、「显示侧栏」和搜索框落在同一条工具栏上，
          不再横跨图标列和列表栏两种底色（11-30 改） */}
      <div className="drag -mx-2 h-14 w-[calc(100%+16px)] flex-none bg-page-list" />
      {navGroups.map((group, i) => (
        <nav
          key={i}
          className={cn("flex w-full flex-col gap-1", i > 0 && "mt-4")}
        >
          {group.map((item) => (
            <RailLink key={item.path} item={item} />
          ))}
        </nav>
      ))}
      <nav className="mt-auto flex w-full flex-col gap-1">
        {status?.offline && (
          <div
            role="status"
            title="离线"
            aria-label="离线"
            className="grid h-9 place-items-center"
          >
            <span className="size-1.5 rounded-full bg-t2" />
          </div>
        )}
        {navFoot.map((item) => (
          <RailLink key={item.path} item={item} />
        ))}
      </nav>
    </aside>
  );
}

const railClass = (active: boolean) =>
  cn(
    "no-drag relative grid h-9 w-full place-items-center rounded-md text-t2 outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
    active ? "bg-sel text-t1" : "hover:bg-hover",
  );

function RailLink({ item, owed }: { item: NavItem; owed?: boolean }) {
  const Icon = item.icon;
  const body = (
    <>
      <Icon className="size-[18px] stroke-[1.5]" />
      {owed && (
        <span className="absolute top-1.5 right-2.5 size-1.5 rounded-full bg-seal" />
      )}
    </>
  );
  if (item.window)
    return (
      <button
        type="button"
        title={item.label}
        aria-label={item.label}
        className={railClass(false)}
        onClick={() => void Browser.show()}
      >
        {body}
      </button>
    );
  return (
    <NavLink
      to={item.path}
      title={item.label}
      aria-label={item.label}
      className={({ isActive }) => railClass(isActive)}
    >
      {body}
    </NavLink>
  );
}

// 断网时侧栏底部一行「离线」，不弹窗；网络任务暂停、每分钟探测，恢复后自己消失（BRW-08，原型 r8-errors）
function Offline() {
  const status = useBackground();
  if (!status?.offline) return null;
  return (
    <div
      role="status"
      className="flex h-9 items-center gap-2 pr-2 pl-1 text-t2"
    >
      <span className="grid size-6 place-items-center">
        <span className="size-1.5 rounded-full bg-t2" />
      </span>
      离线
    </div>
  );
}
