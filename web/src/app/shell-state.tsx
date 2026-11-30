// 外壳状态：侧栏、列表和详情怎么排，助手浮窗开没开，各栏多宽。断点见 DESIGN.md「间距和尺寸」。
// 侧栏听你的：点「显示侧栏」就钉住（占一栏），点「隐藏侧栏」就收成一列 56 的图标，都记在本机。
// 窗口窄到放不下（不到 720）时只留图标，点「显示侧栏」临时盖在内容上，选完一项自动收回。
// 没表过态（auto）时：放得下侧栏 + 列表 + 详情才占一栏，否则收起。
// 助手是右下角的浮窗，不占栏宽。栏宽可以拖，也存在本机。
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

// wide：列表和详情并排；single：合成一栏（没选中显示列表，选中了显示详情）
export type Layout = "wide" | "single";

export type Pane = "sidebar" | "list" | "panel" | "lab";

// 默认宽度和能拖的范围
export const PANES: Record<
  Pane,
  { initial: number; min: number; max: number }
> = {
  sidebar: { initial: 240, min: 200, max: 320 },
  list: { initial: 352, min: 280, max: 480 },
  panel: { initial: 400, min: 340, max: 640 },
  lab: { initial: 300, min: 240, max: 440 },
};

// 列表 280 + 详情 400：主区窄于这个就合成一栏
const LIST_DETAIL_MIN = 680;
// 窗口窄于这个，侧栏只能临时盖在内容上
const SIDEBAR_COLUMN_MIN = 720;
// 侧栏收起后的图标列
export const RAIL_WIDTH = 56;

const PANES_KEY = "cv.panes";
const SIDEBAR_KEY = "cv.sidebar";
const LAUNCHER_KEY = "cv.launcher";

// 助手呼出按钮（卡通形象）贴在窗口左边还是右边、离底多少；助手浮窗跟着开在同一边
export type LauncherPos = { side: "left" | "right"; bottom: number };

function loadLauncher(): LauncherPos {
  try {
    const v = JSON.parse(
      localStorage.getItem(LAUNCHER_KEY) ?? "null",
    ) as LauncherPos | null;
    if (
      v &&
      (v.side === "left" || v.side === "right") &&
      typeof v.bottom === "number"
    )
      return v;
  } catch {}
  return { side: "right", bottom: 24 };
}

type Widths = Record<Pane, number>;
type SidebarPref = "auto" | "shown" | "hidden";

function loadWidths(): Widths {
  const widths = Object.fromEntries(
    Object.entries(PANES).map(([k, v]) => [k, v.initial]),
  ) as Widths;
  try {
    const saved = JSON.parse(
      localStorage.getItem(PANES_KEY) ?? "{}",
    ) as Partial<Widths>;
    for (const pane of Object.keys(PANES) as Pane[]) {
      const v = saved[pane];
      if (typeof v === "number") widths[pane] = clampPane(pane, v);
    }
  } catch {}
  return widths;
}

function loadSidebarPref(): SidebarPref {
  try {
    const v = localStorage.getItem(SIDEBAR_KEY);
    if (v === "shown" || v === "hidden") return v;
  } catch {}
  return "auto";
}

export function clampPane(pane: Pane, width: number) {
  const { min, max } = PANES[pane];
  return Math.round(Math.min(max, Math.max(min, width)));
}

type ShellState = {
  layout: Layout;
  // column：侧栏占一栏；visible：占一栏或临时盖在内容上
  sidebarColumn: boolean;
  sidebarVisible: boolean;
  toggleSidebar: () => void;
  closeSidebarOverlay: () => void;
  panelOpen: boolean;
  openPanel: () => void;
  // 从别的页面让助手开一段新对话、输入框里先放好这句话（不替你发出）
  ask: (text: string) => void;
  prompt?: { text: string; at: number };
  togglePanel: () => void;
  closePanel: () => void;
  widths: Widths;
  // 拖动中只改界面，松手时 save 才写进本机
  setWidth: (pane: Pane, width: number, save?: boolean) => void;
  launcher: LauncherPos;
  setLauncher: (pos: LauncherPos) => void;
};

const ShellContext = createContext<ShellState>({
  layout: "wide",
  sidebarColumn: true,
  sidebarVisible: true,
  toggleSidebar: () => {},
  closeSidebarOverlay: () => {},
  panelOpen: false,
  openPanel: () => {},
  ask: () => {},
  togglePanel: () => {},
  closePanel: () => {},
  widths: loadWidths(),
  setWidth: () => {},
  launcher: loadLauncher(),
  setLauncher: () => {},
});

export function ShellProvider({ children }: { children: ReactNode }) {
  const [width, setWindowWidth] = useState(() => window.innerWidth);
  const [sidebarPref, setSidebarPref] = useState(loadSidebarPref);
  const [overlayOpen, setOverlayOpen] = useState(false);
  // 从菜单栏「询问助手」重新打开的主窗口地址里带 assistant：一打开就展开助手
  const [panelOpen, setPanelOpen] = useState(() =>
    new URLSearchParams(location.search).has("assistant"),
  );
  const [widths, setWidths] = useState(loadWidths);
  const [launcher, setLauncherState] = useState(loadLauncher);
  const setLauncher = useCallback((pos: LauncherPos) => {
    setLauncherState(pos);
    try {
      localStorage.setItem(LAUNCHER_KEY, JSON.stringify(pos));
    } catch {}
  }, []);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const sidebarColumn =
    sidebarPref === "hidden"
      ? false
      : sidebarPref === "shown"
        ? width >= SIDEBAR_COLUMN_MIN
        : width - widths.sidebar >= LIST_DETAIL_MIN;
  const contentWidth = width - (sidebarColumn ? widths.sidebar : RAIL_WIDTH);
  const layout: Layout = contentWidth >= LIST_DETAIL_MIN ? "wide" : "single";

  useEffect(() => {
    if (sidebarColumn) setOverlayOpen(false);
  }, [sidebarColumn]);

  const savePref = useCallback((pref: SidebarPref) => {
    setSidebarPref(pref);
    try {
      localStorage.setItem(SIDEBAR_KEY, pref);
    } catch {}
  }, []);
  const toggleSidebar = useCallback(() => {
    if (sidebarColumn) savePref("hidden");
    else if (width >= SIDEBAR_COLUMN_MIN) savePref("shown");
    else setOverlayOpen((v) => !v);
  }, [sidebarColumn, width, savePref]);
  const closeSidebarOverlay = useCallback(() => setOverlayOpen(false), []);
  const togglePanel = useCallback(() => setPanelOpen((v) => !v), []);
  const closePanel = useCallback(() => setPanelOpen(false), []);
  const openPanel = useCallback(() => setPanelOpen(true), []);
  const [prompt, setPrompt] = useState<{ text: string; at: number }>();
  const ask = useCallback((text: string) => {
    setPrompt({ text, at: Date.now() });
    setPanelOpen(true);
  }, []);
  const setWidth = useCallback((pane: Pane, px: number, save?: boolean) => {
    setWidths((prev) => {
      const next = { ...prev, [pane]: clampPane(pane, px) };
      if (save) {
        try {
          localStorage.setItem(PANES_KEY, JSON.stringify(next));
        } catch {}
      }
      return next;
    });
  }, []);
  const value = useMemo(
    () =>
      ({
        layout,
        sidebarColumn,
        sidebarVisible: sidebarColumn || overlayOpen,
        toggleSidebar,
        closeSidebarOverlay,
        panelOpen,
        openPanel,
        ask,
        prompt,
        togglePanel,
        closePanel,
        widths,
        setWidth,
        launcher,
        setLauncher,
      }) as ShellState,
    [
      layout,
      sidebarColumn,
      overlayOpen,
      toggleSidebar,
      closeSidebarOverlay,
      panelOpen,
      openPanel,
      ask,
      prompt,
      togglePanel,
      closePanel,
      widths,
      setWidth,
      launcher,
      setLauncher,
    ],
  );
  return (
    <ShellContext.Provider value={value}>{children}</ShellContext.Provider>
  );
}

export function useShell() {
  return useContext(ShellContext);
}
