import {
  BookOpen,
  Briefcase,
  Calendar,
  ChartColumn,
  FileText,
  Gauge,
  Globe,
  Inbox,
  type LucideIcon,
  Mic,
  Send,
  Settings,
  User,
} from "lucide-react";

// window：点了不切页面，而是打开另一个窗口（浏览器窗口，BRW-01）
export type NavItem = {
  path: string;
  label: string;
  icon: LucideIcon;
  window?: boolean;
};

// 侧栏两组，只靠留白分开：流程；素材（助手干活时读的东西）。见设计「页面」。
// 助手不在侧栏：点窗口角上的 Xy 或按 ⌘J 打开浮窗（web/src/assistant/Launcher.tsx）。
export const navGroups: NavItem[][] = [
  [
    { path: "/inbox", label: "待处理", icon: Inbox },
    { path: "/jobs", label: "岗位", icon: Briefcase },
    { path: "/applications", label: "投递", icon: Send },
    { path: "/interviews", label: "面试", icon: Mic },
    { path: "/agenda", label: "日程", icon: Calendar },
    { path: "/progress", label: "进度", icon: ChartColumn },
  ],
  [
    { path: "/resume", label: "简历", icon: FileText },
    { path: "/library", label: "面经", icon: BookOpen },
    { path: "/ability", label: "能力", icon: Gauge },
    { path: "/profile", label: "资料", icon: User },
  ],
];

export const navFoot: NavItem[] = [
  { path: "/browser", label: "浏览器", icon: Globe, window: true },
  { path: "/settings", label: "设置", icon: Settings },
];

// ⌘1–⌘9 依次切到这些页面；助手用 ⌘J
export const shortcutPages = navGroups.flat().slice(0, 9);
