// 设置 · 浏览器（BRW-01、02、13）：默认搜索引擎；三个会话的登录数据分别清除。App 不存任何网站密码，登录状态只在会话里。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ConfirmButton } from "@/components/confirm-button";
import { Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Segmented } from "@/components/segmented";
import { Browser } from "@/mygo";

const engines = [
  { value: "duckduckgo", label: "DuckDuckGo" },
  { value: "bing", label: "必应" },
  { value: "baidu", label: "百度" },
];

const sessions = [
  { kind: "boss", label: "BOSS 直聘" },
  { kind: "jobs", label: "官网与网申" },
  { kind: "normal", label: "常规浏览" },
];

export function BrowserSettings() {
  const client = useQueryClient();
  const engine = useQuery({
    queryKey: ["browser", "engine"],
    queryFn: () => Browser.searchEngine(),
    meta: { tables: ["settings"] },
  });
  const warning = useQuery({
    queryKey: ["browser", "os"],
    queryFn: () => Browser.osWarning(),
  });
  const [error, setError] = useState<string>();

  const setEngine = async (value: string) => {
    setError(undefined);
    try {
      await Browser.setSearchEngine(value);
      await client.invalidateQueries({ queryKey: ["browser", "engine"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div>
      <Title>浏览器</Title>
      {warning.data && <p className="mt-4 mb-0 text-seal">{warning.data}</p>}
      {error && <p className="mt-4 mb-0 text-seal">{error}</p>}
      <Section title="搜索引擎">
        {engine.data && (
          <Segmented
            className="mt-3"
            value={engine.data}
            options={engines}
            onChange={setEngine}
          />
        )}
      </Section>
      <Section title="登录数据">
        <div className="mt-2 flex flex-col">
          {sessions.map((s) => (
            <SessionRow
              key={s.kind}
              kind={s.kind}
              label={s.label}
              onError={setError}
            />
          ))}
        </div>
        <p className="mt-2 mb-0 text-xs text-t2">
          清除后，这一组网站都要重新登录。
        </p>
      </Section>
    </div>
  );
}

// 清除不能撤销：点一下变「确认清除」，4 秒内不点就恢复（DESIGN.md「不能撤销的删除」）
function SessionRow({
  kind,
  label,
  onError,
}: {
  kind: string;
  label: string;
  onError: (e?: string) => void;
}) {
  const [done, setDone] = useState(false);

  const clear = async () => {
    onError(undefined);
    try {
      await Browser.clearSession(kind);
      setDone(true);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex h-12 items-center justify-between">
      <span>{label}</span>
      {done ? (
        <span className="text-t2">已清除</span>
      ) : (
        <ConfirmButton
          label="清除"
          armedLabel="确认清除"
          busyLabel="清除中"
          armedVariant="primary"
          onConfirm={clear}
        />
      )}
    </div>
  );
}
