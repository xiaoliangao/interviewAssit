import { useEffect, useState } from "react";
import { events, Profile } from "@/mygo";
import { useTargets } from "@/pages/profile/Target";
import { Outlet, useNavigate } from "react-router";
import { shortcutPages } from "./nav";
import { AssistantPanel } from "@/assistant/AssistantPanel";
import { CommandPalette } from "./CommandPalette";
import { Launcher } from "@/assistant/Launcher";
import { RAIL_WIDTH, ShellProvider, useShell } from "./shell-state";
import { Onboarding, useOnboarding } from "./Onboarding";
import { Rail, Sidebar } from "./Sidebar";
import { ShieldLayer, useShieldState } from "./ShieldLayer";

function Frame() {
  const shell = useShell();
  const navigate = useNavigate();
  const { togglePanel, openPanel } = shell;
  const shielded = useShieldState()?.on ?? false;
  const [palette, setPalette] = useState(false);

  // 菜单栏里点「待处理」「询问助手」：主窗口开着时由后端发 shell:open 过来
  useEffect(
    () =>
      events.shellOpen.on((target) =>
        target === "assistant" ? openPanel() : navigate(target),
      ),
    [navigate, openPanel],
  );

  // ⌃1–⌃9 切求职方向（按创建顺序，SET-06）
  const { targets } = useTargets();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.metaKey || e.altKey) return;
      const t = targets[Number(e.key) - 1];
      if (/^[1-9]$/.test(e.key) && t) {
        e.preventDefault();
        void Profile.setCurrentTarget(t.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [targets]);

  // ⌘1–⌘9 切页面，⌘, 打开设置，⌘K 命令面板
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.altKey || e.ctrlKey) return;
      if (e.key === "k") {
        e.preventDefault();
        setPalette((v) => !v);
        return;
      }
      if (e.key === "j") {
        e.preventDefault();
        togglePanel();
        return;
      }
      if (e.key === ",") {
        e.preventDefault();
        navigate("/settings");
        return;
      }
      const n = Number(e.key);
      const page = shortcutPages[n - 1];
      if (n >= 1 && page) {
        e.preventDefault();
        navigate(page.path);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, togglePanel]);

  const columns = `${shell.sidebarColumn ? shell.widths.sidebar : RAIL_WIDTH}px minmax(0, 1fr)`;
  return (
    <div
      className="relative isolate grid h-full"
      style={{ gridTemplateColumns: columns }}
    >
      {/* 主题色底（设置 · 外观）；没选主题色时 --field 为空，这一层不显示 */}
      <div
        aria-hidden
        className="theme-field pointer-events-none absolute inset-0 -z-10"
      >
        <div className="theme-grain absolute inset-0" />
      </div>
      {shell.sidebarColumn ? <Sidebar /> : <Rail />}
      {!shell.sidebarColumn && shell.sidebarVisible && (
        // 窗口太窄放不下侧栏：临时盖在内容上，点外面或选完一项收回
        <>
          <div
            className="absolute inset-0 z-10"
            onClick={shell.closeSidebarOverlay}
          />
          <Sidebar overlay />
        </>
      )}
      <div className="min-h-0 min-w-0">
        <Outlet />
      </div>
      {/* 助手浮窗一直挂着，收起只是藏起来：再打开还是刚才那段对话、没发出去的草稿也在。
          护盾开着时助手整个不出现（面试中不给提示） */}
      {!shielded && <AssistantPanel open={shell.panelOpen} />}
      {!shielded && <Launcher />}
      <ShieldLayer />
      {palette && <CommandPalette shielded={shielded} onClose={() => setPalette(false)} />}
    </div>
  );
}

// 第一次打开先走三步（SET-08）；三步都做完或跳过之后不再出现
function Gate() {
  const onboarding = useOnboarding();
  const [finished, setFinished] = useState(false);
  const o = onboarding.data;
  if (!o && !onboarding.error) return null;
  if (o && !finished && !o.dismissed && !(o.model && o.experience && o.target))
    return <Onboarding state={o} onFinish={() => setFinished(true)} />;
  return <Frame />;
}

export function Shell() {
  return (
    <ShellProvider>
      <Gate />
    </ShellProvider>
  );
}
