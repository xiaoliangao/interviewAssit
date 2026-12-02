// 设置 · 隐私（原型 r5/privacy）：连上的账号（邮箱、GitHub，11-30 从「连接」挪来）、发给模型和 Jev 的内容，
// 通知里显示不显示 HR 消息原文（PRG-14，默认不显示），最近发送记录（PRIV-09）。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Switch } from "@/components/switch";
import { Notices } from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { GitHubConnection, MailAccounts, SentLists } from "./Accounts";
import { SentLog } from "./SentLog";

export function PrivacySettings() {
  const client = useQueryClient();
  const body = useQuery({
    queryKey: ["notices", "show-body"],
    queryFn: () => Notices.showBody(),
    meta: { tables: ["settings"] },
  });
  const [error, setError] = useState<string>();

  return (
    <div>
      <Title>隐私</Title>
      <Section title="账号">
        <MailAccounts />
        <GitHubConnection />
      </Section>
      <SentLists />
      <Section title="通知">
        {error && <p className="mt-4 mb-0 text-seal">{error}</p>}
        <div className="mt-3 grid grid-cols-[1fr_auto] items-center gap-x-4">
          <span>通知中显示 HR 消息原文</span>
          <Switch
            label="通知中显示 HR 消息原文"
            checked={body.data ?? false}
            disabled={body.isPending}
            onChange={async (on) => {
              setError(undefined);
              try {
                await Notices.setShowBody(on);
                await client.invalidateQueries({ queryKey: ["notices"] });
              } catch (e) {
                setError(message(e));
              }
            }}
          />
        </div>
      </Section>
      <SentLog />
    </div>
  );
}
