import {
  Bell,
  Briefcase,
  Cpu,
  Database,
  Globe,
  Info,
  Link as LinkIcon,
  type LucideIcon,
  Palette,
  Plug,
  Shield,
  Wallet,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { ListDetail, SearchBox, Title } from "@/components/layout";
import { useShell } from "@/app/shell-state";
import { cn } from "@/lib/utils";
import { AppearanceSettings } from "./Appearance";
import { BrowserSettings } from "./BrowserSettings";
import { AboutSettings } from "./AboutSettings";
import { AutomationSettings } from "./AutomationSettings";
import { JobsSettings } from "./JobsSettings";
import { Models } from "./Models";
import { ConnectionsSettings } from "./ConnectionsSettings";
import { NotificationSettings } from "./NotificationSettings";
import { DataSettings } from "./DataSettings";
import { SpendingSettings } from "./SpendingSettings";
import { PrivacySettings } from "./PrivacySettings";
import { WebSettings } from "./WebSettings";

const sections: { key: string; label: string; icon: LucideIcon }[] = [
  { key: "models", label: "模型", icon: Cpu },
  { key: "spending", label: "花费", icon: Wallet },
  { key: "automation", label: "自动化", icon: Zap },
  { key: "privacy", label: "隐私", icon: Shield },
  { key: "connections", label: "连接", icon: LinkIcon },
  { key: "jobs", label: "岗位与打分", icon: Briefcase },
  { key: "web", label: "联网与工具", icon: Plug },
  { key: "data", label: "数据与备份", icon: Database },
  { key: "browser", label: "浏览器", icon: Globe },
  { key: "notifications", label: "通知", icon: Bell },
  { key: "appearance", label: "外观", icon: Palette },
  { key: "about", label: "关于", icon: Info },
];

export function Settings() {
  const { section } = useParams();
  const navigate = useNavigate();
  const shell = useShell();
  const [query, setQuery] = useState("");
  const current = sections.find((s) => s.key === section);
  const shown = sections.filter((s) => s.label.includes(query.trim()));

  return (
    <ListDetail
      hasSelection={!!current}
      onBack={() => navigate("/settings")}
      listToolbar={<SearchBox value={query} onChange={setQuery} />}
      list={
        <div className="flex flex-col gap-1">
          {shown.map((s) => {
            const Icon = s.icon;
            // 一栏布局还没进任何一项时不高亮；宽的时候默认显示第一项
            const selected =
              (current ?? (shell.layout === "single" ? undefined : sections[0]))
                ?.key === s.key;
            return (
              <button
                key={s.key}
                type="button"
                aria-selected={selected}
                onClick={() => navigate(`/settings/${s.key}`)}
                className={cn(
                  "grid grid-cols-[24px_1fr] items-center gap-2 rounded-lg px-3 py-2 text-left outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
                  selected ? "bg-sel" : "hover:bg-hover",
                )}
              >
                <span className="grid size-6 place-items-center text-t2">
                  <Icon className="size-[18px] stroke-[1.5]" />
                </span>
                {s.label}
              </button>
            );
          })}
        </div>
      }
      detail={<Detail section={(current ?? sections[0])!} />}
    />
  );
}

function Detail({ section }: { section: (typeof sections)[number] }) {
  if (section.key === "models") return <Models />;
  if (section.key === "appearance") return <AppearanceSettings />;
  if (section.key === "browser") return <BrowserSettings />;
  if (section.key === "jobs") return <JobsSettings />;
  if (section.key === "automation") return <AutomationSettings />;
  if (section.key === "about") return <AboutSettings />;
  if (section.key === "web") return <WebSettings />;
  if (section.key === "privacy") return <PrivacySettings />;
  if (section.key === "connections") return <ConnectionsSettings />;
  if (section.key === "notifications") return <NotificationSettings />;
  if (section.key === "spending") return <SpendingSettings />;
  if (section.key === "data") return <DataSettings />;
  return <Title>{section.label}</Title>;
}
