// 设置 · 联网与工具（原型 r8-settings-web，JOB-10）：搜索主用 AnySearch、备用 DeepSeek；今日次数和连接状态。
// AnySearch 的 key 存在本机 secrets.json（0600），这里不回显。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Search } from "lucide-react";
import { useState } from "react";
import { InfoTip } from "@/components/info-tip";
import { Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { type ProviderStatus, Web } from "@/mygo";
import { message } from "@/pages/profile/catalog";

const names: Record<string, string> = {
  anysearch: "AnySearch",
  deepseek: "DeepSeek 搜索",
};

export function WebSettings() {
  const status = useQuery({
    queryKey: ["web", "status"],
    queryFn: () => Web.status(),
    meta: { tables: ["usage", "settings"] },
  });
  return (
    <div>
      <Title>联网与工具</Title>
      <Section title="搜索">
        <div className="mt-2 flex flex-col">
          {(status.data?.providers ?? []).map((p) => (
            <Provider key={p.name} p={p} />
          ))}
        </div>
      </Section>
    </div>
  );
}

function Provider({ p }: { p: ProviderStatus }) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string>();
  const primary = p.role === "primary";
  const sub = primary
    ? `主用 · 今日 ${p.today}${p.daily_limit != null ? ` / ${p.daily_limit}` : ""} 次`
    : p.state === "no_key"
      ? "备用 · 模型设置里未填写 DeepSeek key"
      : `备用 · 使用模型的 DeepSeek key · 今日 ${p.today} 次`;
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
