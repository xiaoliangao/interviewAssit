// 设置 · 自动化（APP-19、23、24，原型 r4/settings）：网申、BOSS 打招呼、BOSS 发简历各自的级别，每日上限，
// 以及始终由你处理的几类验证。网申没有级别 2；级别 3「有把握时提交」由 Jev 闸门放行（11-30 加，ADJ-06），没配 Jev 时不能选。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Segmented } from "@/components/segmented";
import { Input } from "@/components/ui/input";
import { Applications, type Automation } from "@/mygo";
import { message } from "@/pages/profile/catalog";

const levels: Record<keyof Automation, [number, string][]> = {
  apply: [[0, "仅草稿"], [1, "提交前暂停"], [3, "有把握时提交"]],
  greet: [[0, "仅草稿"], [1, "发送前暂停"], [2, "批量确认"], [3, "全自动"]],
  send_resume: [[0, "仅草稿"], [1, "发送前暂停"], [2, "批量确认"], [3, "触发后发送"]],
};

const neverLabel: Record<string, string> = {
  image_captcha_or_slider: "图形验证码和滑块",
  sms_code: "短信验证码",
  online_assessment: "在线测评",
  sms_verified_registration: "需短信验证的注册",
};

export function AutomationSettings() {
  const client = useQueryClient();
  const [error, setError] = useState<string>();
  const settings = useQuery({
    queryKey: ["automation"],
    queryFn: () => Applications.automationSettings(),
    meta: { tables: ["settings"] },
  }).data;
  // 没配 Jev 时网申不能选级别 3（ADJ-06）；key 在 secrets.json 的 jev.api_key
  const jev = useQuery({ queryKey: ["jev"], queryFn: () => Applications.jevStatus() }).data?.configured ?? false;
  const greet = useQuery({ queryKey: ["quota", "greet"], queryFn: () => Applications.quota("greet"), meta: { tables: ["settings"] } }).data;
  const apply = useQuery({ queryKey: ["quota", "apply"], queryFn: () => Applications.quota("apply"), meta: { tables: ["settings"] } }).data;

  const run = async (f: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await f();
      await client.invalidateQueries({ queryKey: ["automation"] });
      await client.invalidateQueries({ queryKey: ["quota"] });
    } catch (e) {
      setError(message(e));
    }
  };
  if (!settings) return <Title>自动化</Title>;
  const set = (key: keyof Automation, v: string) =>
    run(() => Applications.setAutomation({ apply: settings.apply, greet: settings.greet, send_resume: settings.send_resume, [key]: Number(v) }));

  const row = (label: string, key: keyof Automation) => (
    <>
      <span className="text-t2">{label}</span>
      <span>
        <Segmented
          value={String(settings[key])}
          options={levels[key].map(([n, l]) => ({ value: String(n), label: l, disabled: key === "apply" && n === 3 && !jev }))}
          onChange={(v) => set(key, v)}
        />
      </span>
    </>
  );

  const limit = (label: string, kind: string, unit: string, current?: number) => (
    <>
      <span className="text-t2">{label}</span>
      <span className="flex items-center gap-2">
        <Input
          key={current}
          inputMode="numeric"
          aria-label={`${label}每日上限`}
          className="num w-20"
          defaultValue={current === undefined ? "" : String(current)}
          onBlur={(e) => {
            const n = Number(e.target.value);
            if (Number.isInteger(n) && n >= 0 && n !== current) void run(() => Applications.setQuota(kind, n));
          }}
        />
        <span className="text-t2">{unit}</span>
      </span>
    </>
  );

  return (
    <div>
      <Title>自动化</Title>
      {error && <p className="mt-4 mb-0 text-seal">{error}</p>}
      <div className="mt-6 grid grid-cols-[112px_1fr] items-center gap-x-3 gap-y-3">
        {row("网申", "apply")}
        {row("BOSS 打招呼", "greet")}
        {row("BOSS 发简历", "send_resume")}
      </div>
      <Section title="每日上限">
        <div className="mt-3 grid grid-cols-[112px_1fr] items-center gap-x-3 gap-y-3">
          {limit("打招呼", "greet", "个", greet?.limit)}
          {limit("网申", "apply", "份", apply?.limit)}
        </div>
      </Section>
      <Section title="始终人工处理">
        <div className="mt-3 flex flex-wrap gap-2">
          {settings.never_automatic.map((k) => (
            <span key={k} className="rounded-md bg-fill px-2.5 py-1 text-t2">
              {neverLabel[k] ?? k}
            </span>
          ))}
        </div>
      </Section>
    </div>
  );
}
