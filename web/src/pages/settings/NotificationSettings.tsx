// 设置 · 通知（11-30 加）：三类系统通知和托盘红点各一个开关，默认都开。
// 关掉某一类只是不弹系统通知，「待处理」里照样有；通知里显不显示原文在「隐私」；面试护盾开着时全部静音。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Switch } from "@/components/switch";
import { type NoticeSettings, Notices } from "@/mygo";
import { message } from "@/pages/profile/catalog";

const systemRows: [keyof NoticeSettings, string][] = [
  ["hr_reply", "招聘方回复"],
  ["contact_request", "交换联系方式的请求"],
  ["reminder", "日程提醒"],
];

export function NotificationSettings() {
  const client = useQueryClient();
  const settings = useQuery({
    queryKey: ["notices", "settings"],
    queryFn: () => Notices.settings(),
    meta: { tables: ["settings"] },
  });
  const [error, setError] = useState<string>();
  const set = async (kind: keyof NoticeSettings, on: boolean) => {
    setError(undefined);
    try {
      await Notices.setEnabled(kind, on);
      await client.invalidateQueries({ queryKey: ["notices"] });
    } catch (e) {
      setError(message(e));
    }
  };
  const row = (kind: keyof NoticeSettings, label: string) => (
    <div key={kind} className="flex h-10 items-center justify-between gap-4">
      <span>{label}</span>
      <Switch
        label={label}
        checked={settings.data?.[kind] ?? true}
        disabled={settings.isPending}
        onChange={(on) => void set(kind, on)}
      />
    </div>
  );

  return (
    <div>
      <Title>通知</Title>
      {error && <p className="mt-4 mb-0 text-seal">{error}</p>}
      <Section title="系统通知">
        <div className="mt-2">{systemRows.map(([kind, label]) => row(kind, label))}</div>
      </Section>
      <Section title="托盘">
        <div className="mt-2">{row("tray_dot", "新回复时显示红点")}</div>
      </Section>
    </div>
  );
}
