// 设置 · 模型里的另外三项（11-30 从「连接」「联网与工具」挪进模型）：
// Jev（ADJ-01、03）：网申里的小决定和级别 3 的提交闸门。通过 TypeSafe 官方（本机 key，保存时不校验，校验要花钱）
//   或 OpenRouter（借服务商里 OpenRouter 的 key）；按所选的路用不了时，网申级别 3 降回 1。
// 搜索（原型 r8-settings-web，JOB-10）：主用 AnySearch；备用 DeepSeek 官方的搜索接口，或通过 OpenRouter（联网搜索插件，Exa）。
// 实时语音：百炼 qwen3.8-omni-flash-realtime，只有百炼官方。
// key 只存在本机的密钥文件里，这里不回显；输入框是密码框，提交后清空。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, Check, Scale, Search } from "lucide-react";
import { useState } from "react";
import { ConfirmButton } from "@/components/confirm-button";
import { InfoTip } from "@/components/info-tip";
import { Section } from "@/components/section";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Applications, type ProviderStatus, Voice, Web } from "@/mygo";
import { message } from "@/pages/profile/catalog";

type Via = "official" | "openrouter";
type Fallback = "deepseek" | "openrouter";

const names: Record<string, string> = {
  anysearch: "AnySearch",
  deepseek: "DeepSeek 搜索",
  openrouter: "OpenRouter 搜索",
};

// 生成 Jev 密钥（TypeSafe 控制台，核对于 2026-11-30）
const jevSteps = [
  <>登录 TypeSafe 控制台</>,
  <>
    打开{" "}
    <code className="rounded bg-fill px-1 font-mono text-xs">API Keys</code>
    ，新建一个密钥
  </>,
  <>复制密钥，粘贴到这里</>,
];

export function JevSection() {
  const client = useQueryClient();
  const status = useQuery({
    queryKey: ["jev"],
    queryFn: () => Applications.jevStatus(),
    meta: { tables: ["settings"] },
  });
  const [error, setError] = useState<string>();
  const st = status.data;
  const via = (st?.via ?? "official") as Via;
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["jev"] }),
      client.invalidateQueries({ queryKey: ["automation"] }),
    ]);
  const choose = async (next: Via) => {
    setError(undefined);
    try {
      await Applications.setJevVia(next);
      await refresh();
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <Section
      title="Jev"
      aside={
        <Segmented
          value={via}
          onChange={(v) => void choose(v)}
          options={[
            { value: "official", label: "官方" },
            { value: "openrouter", label: "OpenRouter" },
          ]}
        />
      }
    >
      {st && via === "openrouter" ? (
        <JevViaOpenRouter name={st.openrouter} ready={st.configured} />
      ) : (
        <JevOfficial />
      )}
      {error && <p className="mt-2 mb-0 ml-12 text-seal">{error}</p>}
    </Section>
  );
}

const jevIcon = (
  <span className="grid size-9 place-items-center rounded-[10px] bg-fill text-t2">
    <Scale className="size-[18px] stroke-[1.5]" />
  </span>
);

// 通过 OpenRouter：借服务商里 OpenRouter 的 key，这里不填 key
function JevViaOpenRouter({ name, ready }: { name: string; ready: boolean }) {
  return (
    <div className="mt-3 grid grid-cols-[36px_1fr_auto] items-center gap-x-3">
      {jevIcon}
      <span className="min-w-0">
        <span className="block font-medium">Jev</span>
        <span className={cn("block truncate", name ? "text-t2" : "text-seal")}>
          {name
            ? `网申决策、邮件分拣 · 使用服务商 ${name} 的 key`
            : "服务商里还没有 OpenRouter"}
        </span>
      </span>
      {ready && (
        <span className="flex items-center gap-1 text-t2">
          <Check className="size-4" />
          已配置
        </span>
      )}
    </div>
  );
}

function JevOfficial() {
  const client = useQueryClient();
  const status = useQuery({
    queryKey: ["jev"],
    queryFn: () => Applications.jevStatus(),
    meta: { tables: ["settings"] },
  });
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const st = status.data;
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["jev"] }),
      client.invalidateQueries({ queryKey: ["automation"] }),
    ]);

  if (st?.configured && st.via === "official") {
    return (
      <div className="group mt-3 grid grid-cols-[36px_1fr_auto] items-center gap-x-3">
        {jevIcon}
        <span className="min-w-0">
          <span className="block font-medium">Jev</span>
          <span className="block truncate text-t2">
            {["网申决策、邮件分拣", st.key_hint].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className="flex items-center gap-2">
          <span className="hidden group-focus-within:flex group-hover:flex">
            <ConfirmButton
              label="删除"
              armedLabel="确认删除"
              variant="text"
              onConfirm={async () => {
                await Applications.removeJevKey();
                await refresh();
              }}
            />
          </span>
          <span className="flex items-center gap-1 text-t2 group-focus-within:hidden group-hover:hidden">
            <Check className="size-4" />
            已配置
          </span>
        </span>
      </div>
    );
  }

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await Applications.saveJevKey(key.trim());
      setKey("");
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mt-3 grid grid-cols-[36px_1fr] items-center gap-x-3">
        {jevIcon}
        <span>
          <span className="block font-medium">Jev</span>
          <span className="block text-t2">网申决策、邮件分拣</span>
        </span>
      </div>
      <form
        className="mt-5 ml-12 grid grid-cols-[96px_1fr] items-center gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (key.trim() && !busy) void save();
        }}
      >
        <span className="flex items-center gap-1 text-t2">
          密钥
          <InfoTip
            title="生成 Jev 密钥"
            steps={jevSteps}
            link="打开 TypeSafe 控制台"
            checked="2026-11-30"
            onOpenLink={() => Web.openOfficialPage("jev.api_key")}
          />
        </span>
        <Input
          className="h-9 max-w-80 font-mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label="Jev 密钥"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <span className="col-start-2 mt-1">
          <Button
            type="submit"
            variant="primary"
            disabled={!key.trim() || busy}
          >
            保存
          </Button>
        </span>
        {error && <span className="col-start-2 text-seal">{error}</span>}
      </form>
    </>
  );
}

export function SearchSection() {
  const client = useQueryClient();
  const status = useQuery({
    queryKey: ["web", "status"],
    queryFn: () => Web.status(),
    meta: { tables: ["usage", "settings"] },
  });
  const [error, setError] = useState<string>();
  const st = status.data;
  const choose = async (next: Fallback) => {
    setError(undefined);
    try {
      await Web.setSearchFallback(next);
      await client.invalidateQueries({ queryKey: ["web", "status"] });
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <Section
      title="搜索"
      aside={
        st && (
          <span className="flex items-center gap-2">
            备用
            <Segmented
              value={(st.fallback || "deepseek") as Fallback}
              onChange={(v) => void choose(v)}
              options={[
                { value: "deepseek", label: "DeepSeek" },
                { value: "openrouter", label: "OpenRouter" },
              ]}
            />
          </span>
        )
      }
    >
      <div className="mt-2 flex flex-col">
        {(st?.providers ?? []).map((p) => (
          <Provider key={p.name} p={p} openrouter={st?.openrouter ?? ""} />
        ))}
      </div>
      {error && <p className="mt-2 mb-0 ml-12 text-seal">{error}</p>}
    </Section>
  );
}

function Provider({
  p,
  openrouter,
}: {
  p: ProviderStatus;
  openrouter: string;
}) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string>();
  const primary = p.role === "primary";
  const sub = primary
    ? `主用 · 今日 ${p.today}${p.daily_limit != null ? ` / ${p.daily_limit}` : ""} 次`
    : p.name === "openrouter"
      ? p.state === "no_key"
        ? "备用 · 服务商里还没有 OpenRouter"
        : `备用 · 使用服务商 ${openrouter} 的 key · 今日 ${p.today} 次`
      : p.state === "no_key"
        ? "备用 · 服务商里未填写 DeepSeek key"
        : `备用 · 使用服务商的 DeepSeek key · 今日 ${p.today} 次`;
  const state =
    p.state === "ok" ? "已连接" : p.state === "no_key" ? "未连接" : "连接失败";
  const run = async (f: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await f();
      setEditing(false);
      setKey("");
      await client.invalidateQueries({ queryKey: ["web", "status"] });
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <div className="py-2">
      <div className="grid grid-cols-[36px_1fr_auto] items-center gap-3">
        <span className="grid size-9 place-items-center rounded-[10px] bg-fill text-t2">
          <Search className="size-[18px] stroke-[1.5]" />
        </span>
        <span className="min-w-0">
          <span className="flex items-center gap-1 font-medium">
            {names[p.name] ?? p.name}
            {primary && (
              <InfoTip
                title="获取 AnySearch key"
                steps={[
                  "打开 AnySearch 官网并注册账号",
                  "在控制台创建一个 API key",
                  "复制 key，回到这里点「填写 key」粘贴",
                ]}
                link="anysearch.com/docs"
                checked="2026-11-30"
                onOpenLink={() => Web.openOfficialPage("anysearch")}
              />
            )}
          </span>
          <span className="block truncate text-t2">
            {p.state === "error" && p.detail ? p.detail : sub}
          </span>
        </span>
        <span className="flex items-center gap-2">
          <span
            className={cn(
              "flex items-center gap-1",
              p.state === "ok" ? "text-t1" : "text-t2",
            )}
          >
            {p.state === "ok" && <Check className="size-4 stroke-[1.5]" />}
            {state}
          </span>
          {primary && !editing && (
            <Button variant="text" onClick={() => setEditing(true)}>
              填写 key
            </Button>
          )}
        </span>
      </div>
      {editing && (
        <form
          className="mt-3 ml-12 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (key.trim()) run(() => Web.setAnySearchKey(key.trim()));
          }}
        >
          <Input
            type="password"
            autoFocus
            className="num flex-1"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            aria-label="AnySearch key"
          />
          <Button
            type="button"
            variant="text"
            onClick={() => run(() => Web.clearAnySearchKey())}
          >
            清除
          </Button>
          <Button type="submit" variant="secondary" disabled={!key.trim()}>
            保存
          </Button>
        </form>
      )}
      {error && <div className="mt-2 ml-12 text-seal">{error}</div>}
    </div>
  );
}

const bailianSteps = [
  <>
    打开百炼控制台（华北 2 北京）的 API Key 页面，点「创建 API
    Key」，归属业务空间选默认业务空间
  </>,
  <>创建后立即复制密钥，关闭弹窗后只能看到脱敏值</>,
  <>在控制台首页点右上角的图标，复制「业务空间 ID」</>,
];

// 实时语音：百炼的 API Key 和业务空间 ID，存在本机密钥文件，不进数据库。只有百炼官方：OpenRouter 没有实时语音接口
export function VoiceSection() {
  return (
    <Section title="实时语音">
      <VoiceConnection />
    </Section>
  );
}

function VoiceConnection() {
  const client = useQueryClient();
  const status = useQuery({
    queryKey: ["voice-key"],
    queryFn: () => Voice.keyStatus(),
  });
  const [key, setKey] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const st = status.data;
  const refresh = () => client.invalidateQueries({ queryKey: ["voice-key"] });

  const icon = (
    <span className="grid size-9 place-items-center rounded-[10px] bg-fill text-t2">
      <AudioLines className="size-[18px] stroke-[1.5]" />
    </span>
  );

  if (st?.configured) {
    return (
      <div className="group mt-3 grid grid-cols-[36px_1fr_auto] items-center gap-x-3">
        {icon}
        <span className="min-w-0">
          <span className="block font-medium">百炼语音</span>
          <span className="block truncate text-t2">
            {["实时语音面试", st.key_hint].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className="flex items-center gap-2">
          <span className="hidden group-focus-within:flex group-hover:flex">
            <ConfirmButton
              label="删除"
              armedLabel="确认删除"
              variant="text"
              onConfirm={async () => {
                await Voice.removeKey();
                await refresh();
              }}
            />
          </span>
          <span className="flex items-center gap-1 text-t2 group-focus-within:hidden group-hover:hidden">
            <Check className="size-4" />
            已配置
          </span>
        </span>
      </div>
    );
  }

  const ready = key.trim() !== "" && workspace.trim() !== "" && !busy;
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await Voice.saveKey(key.trim(), workspace.trim());
      setKey("");
      setWorkspace("");
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mt-3 grid grid-cols-[36px_1fr] items-center gap-x-3">
        {icon}
        <span>
          <span className="block font-medium">百炼语音</span>
          <span className="block text-t2">实时语音模拟面试</span>
        </span>
      </div>
      <form
        className="mt-5 ml-12 grid grid-cols-[96px_1fr] items-center gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void save();
        }}
      >
        <span className="flex items-center gap-1 text-t2">
          密钥
          <InfoTip
            title="获取百炼 API Key 和业务空间 ID"
            steps={bailianSteps}
            link="打开百炼控制台"
            checked="2026-11-30"
            onOpenLink={() => Web.openOfficialPage("bailian.api_key")}
          />
        </span>
        <Input
          className="h-9 max-w-80 font-mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label="百炼 API Key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <span className="text-t2">业务空间 ID</span>
        <Input
          className="h-9 max-w-80 font-mono"
          autoComplete="off"
          spellCheck={false}
          aria-label="业务空间 ID"
          value={workspace}
          onChange={(e) => setWorkspace(e.target.value)}
        />
        <span className="col-start-2 mt-1">
          <Button type="submit" variant="primary" disabled={!ready}>
            保存
          </Button>
        </span>
        {error && <span className="col-start-2 text-seal">{error}</span>}
      </form>
    </>
  );
}
