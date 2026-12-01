// 资料（设计「资料」，第 7 步 SET-04～09）：经历、目标、记忆、登记、附件五段，列表工具栏里切换。
// 导入的草稿（/profile/import/<编号>）占满列表和详情两栏：左边原文、右边条目（SET-02）。
// 从 GitHub 导入在 /profile/github/<仓库编号>。
import { ChevronLeft } from "lucide-react";
import { useNavigate, useParams } from "react-router";
import { Page } from "@/components/layout";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { AttachmentsTab } from "./Attachments";
import { ExperienceTab } from "./Experience";
import { GitHubImport } from "./GitHubImport";
import { ImportReview } from "./ImportReview";
import { MemoryTab } from "./Memory";
import { RegistryTab } from "./Registry";
import { TargetTab } from "./Target";

type Tab = "experience" | "target" | "memory" | "registry" | "attachments";

const tabs: { value: Tab; label: string }[] = [
  { value: "experience", label: "经历" },
  { value: "target", label: "目标" },
  { value: "memory", label: "记忆" },
  { value: "registry", label: "登记" },
  { value: "attachments", label: "附件" },
];

export function Profile() {
  const params = useParams();
  const navigate = useNavigate();

  if (params.tab === "import" && params.id) {
    const back = () => navigate("/profile/experience");
    return (
      <Page
        toolbar={
          <Button
            variant="text"
            className="no-drag gap-0.5 pl-2"
            onClick={back}
          >
            <ChevronLeft className="size-[18px] stroke-[1.5]" />
            经历
          </Button>
        }
      >
        <ImportReview
          key={params.id}
          id={Number(params.id)}
          onDone={back}
          onLater={back}
        />
      </Page>
    );
  }

  // 从 GitHub 导入（GH-02～08，原型 r6/profile-github）：列表是仓库和上传的项目，详情是提取出的要点
  if (params.tab === "github") {
    const id = Number(params.id);
    return <GitHubImport selected={Number.isFinite(id) && id > 0 ? id : undefined} />;
  }

  const tab = (tabs.find((t) => t.value === params.tab)?.value ??
    "experience") as Tab;
  const toolbar = (
    <Segmented
      className="no-drag min-w-0 flex-1 [&>button]:flex-1 [&>button]:px-2"
      value={tab}
      options={tabs}
      onChange={(t) => navigate(`/profile/${t}`)}
    />
  );
  switch (tab) {
    case "memory": {
      const id = Number(params.id);
      return (
        <MemoryTab
          factId={Number.isFinite(id) && id > 0 ? id : undefined}
          toolbar={toolbar}
        />
      );
    }
    case "target":
      return <TargetTab selected={params.id} toolbar={toolbar} />;
    case "registry":
      return <RegistryTab selected={params.id} toolbar={toolbar} />;
    case "attachments":
      return <AttachmentsTab selected={params.id} toolbar={toolbar} />;
    default:
      return <ExperienceTab selected={params.id} toolbar={toolbar} />;
  }
}
