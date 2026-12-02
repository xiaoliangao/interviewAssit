// 列表栏、详情栏和里面的行。尺寸见 DESIGN.md「间距和尺寸」：工具栏 56，列表行内边距 12。
import { ChevronLeft, PanelLeft, Search } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useShell } from "@/app/shell-state";
import { ResizeHandle } from "@/components/resize-handle";

export function Toolbar({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "drag flex h-14 flex-none items-center gap-2 px-4",
        className,
      )}
    >
      {children}
    </div>
  );
}

// 侧栏收成图标列时，列表工具栏最左边出「显示侧栏」按钮（点了就钉住），和侧栏展开时那个按钮在同一个位置
// （离窗口左边 84，避开窗口按钮）：图标列 56 + 工具栏左边距 16 + 这里 4 + 间距 8。
function SidebarToggle() {
  const shell = useShell();
  if (shell.sidebarColumn) return null;
  return (
    <>
      <span className="w-1 flex-none" />
      <Button
        variant="icon"
        className="no-drag"
        aria-label="显示侧栏"
        onClick={shell.toggleSidebar}
      >
        <PanelLeft />
      </Button>
    </>
  );
}

export function SearchBox({
  value,
  onChange,
}: {
  value?: string;
  onChange?: (value: string) => void;
}) {
  return (
    <label className="no-drag flex h-8 min-w-0 flex-1 items-center gap-1 rounded-md bg-fill pr-2 pl-1 text-t2">
      <span className="grid size-6 place-items-center">
        <Search className="size-[18px] stroke-[1.5]" />
      </span>
      <input
        className="h-full w-0 min-w-0 flex-1 bg-transparent text-t1 outline-none placeholder:text-t2"
        placeholder="搜索"
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
      />
    </label>
  );
}

// 列表栏 + 详情栏。窄到一栏时：没选中显示列表，选中了显示详情（详情工具栏左边出返回）。
export function ListDetail({
  list,
  listToolbar,
  listFooter,
  detail,
  detailToolbar,
  hasSelection,
  onBack,
  bleed,
}: {
  list: ReactNode;
  listToolbar?: ReactNode;
  listFooter?: ReactNode; // 列表底下一条（批量操作），不跟着列表滚
  detail: ReactNode;
  detailToolbar?: ReactNode;
  hasSelection: boolean;
  onBack?: () => void;
  bleed?: boolean; // 详情不留边距，自己铺底色（简历预览的画布）
}) {
  const shell = useShell();
  const single = shell.layout === "single";
  const showList = !single || !hasSelection;
  const showDetail = !single || hasSelection;
  return (
    <div
      className="grid h-full min-h-0"
      // 列表宽度可拖；详情至少留 400
      style={{
        gridTemplateColumns: single
          ? "minmax(0, 1fr)"
          : `min(${shell.widths.list}px, calc(100% - 400px)) minmax(0, 1fr)`,
      }}
    >
      {showList && (
        <section className="relative flex min-h-0 min-w-0 flex-col bg-page-list field:shadow-[inset_-1px_0_0_var(--divider)]">
          {!single && (
            <ResizeHandle pane="list" edge="right" label="调整列表宽度" />
          )}
          <Toolbar>
            <SidebarToggle />
            {listToolbar}
          </Toolbar>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">{list}</div>
          {listFooter}
        </section>
      )}
      {showDetail && (
        <main className="flex min-h-0 min-w-0 flex-col bg-page">
          <Toolbar className="justify-end">
            {single && (
              // 一栏时详情页顶在窗口左上角，同样给窗口按钮留出位置
              <>
                <span className="w-[60px] flex-none" />
                <Button
                  variant="text"
                  className="no-drag mr-auto gap-0.5 pl-2"
                  onClick={onBack}
                >
                  <ChevronLeft className="size-[18px] stroke-[1.5]" />
                  返回
                </Button>
              </>
            )}
            {detailToolbar}
          </Toolbar>
          <div
            className={cn(
              "min-h-0 flex-1 overflow-y-auto",
              // 底部留出 Xy 的位置（64 + 距边 16 + 16），最后一行不被它盖住
              !bleed && "px-12 pt-4 pb-24 max-[720px]:px-8",
            )}
          >
            {detail}
          </div>
        </main>
      )}
    </div>
  );
}

// 不分栏的整页（助手、进度这类）。
export function Page({
  toolbar,
  children,
}: {
  toolbar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="flex h-full min-h-0 min-w-0 flex-col bg-page">
      <Toolbar>
        <SidebarToggle />
        {toolbar}
      </Toolbar>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </main>
  );
}

export function Row({
  selected,
  onClick,
  lead,
  title,
  sub,
  meta,
  owed,
}: {
  selected?: boolean;
  onClick?: () => void;
  lead?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  meta?: ReactNode;
  owed?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-selected={selected}
      className={cn(
        "grid w-full items-center gap-x-3 rounded-lg p-3 text-left outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
        lead ? "grid-cols-[36px_1fr_auto]" : "grid-cols-[1fr_auto]",
        selected ? "bg-sel" : "hover:bg-hover",
      )}
    >
      {lead}
      <span className="min-w-0">
        <span className="block truncate font-medium">{title}</span>
        {sub && <span className="block truncate text-t2">{sub}</span>}
      </span>
      <span className="flex flex-col items-end gap-2 self-start">
        {meta && <span className="num text-xs leading-5 text-t2">{meta}</span>}
        {owed && (
          <span className="size-2 rounded-full bg-seal" aria-label="要你决定" />
        )}
      </span>
    </button>
  );
}

export function Avatar({ children }: { children: ReactNode }) {
  return (
    <span className="grid size-9 place-items-center rounded-[10px] bg-fill font-semibold text-t2 [&_svg]:size-[18px] [&_svg]:stroke-[1.5]">
      {children}
    </span>
  );
}

export function GroupLabel({
  children,
  count,
}: {
  children: ReactNode;
  count?: number;
}) {
  return (
    <div className="flex justify-between px-3 pt-6 pb-2 text-xs leading-4 font-semibold text-t2">
      <span>{children}</span>
      {count !== undefined && <span className="num font-normal">{count}</span>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="grid h-full min-h-40 place-items-center text-t2">
      {children}
    </div>
  );
}

export function Title({
  children,
  meta,
}: {
  children: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <div>
      <h1 className="m-0 text-lg leading-6 font-semibold">{children}</h1>
      {meta && <div className="mt-1 text-t2">{meta}</div>}
    </div>
  );
}
