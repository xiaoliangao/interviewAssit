// 面试护盾（PRG-14、INT-17）：开着时整个窗口换成护盾页（助手、侧栏都盖住）；
// 真实面试的护盾一关，弹 3 分钟速记。护盾的开关、到点关闭都在后端，这里只跟着 shield:changed 走。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { events, Interviews, Shield, type ShieldState } from "@/mygo";
import { RecapSheet } from "@/pages/interviews/RecapSheet";
import { ShieldCover } from "./ShieldCover";

function hm(ms: number) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function useShieldState() {
  const client = useQueryClient();
  const state = useQuery({ queryKey: ["shield"], queryFn: () => Shield.state() });
  useEffect(() => events.shieldChanged.on((s) => client.setQueryData(["shield"], s)), [client]);
  return state.data;
}

export function ShieldLayer() {
  const shield = useShieldState();
  // 刚结束的那场真实面试：等你填速记
  const [ended, setEnded] = useState<ShieldState>();

  useEffect(
    () =>
      events.shieldChanged.on((s) => {
        if (!s.on && s.real && s.interview_id) setEnded(s);
      }),
    [],
  );

  if (shield?.on)
    return (
      <div className="fixed inset-0 z-50 bg-bg">
        <ShieldCover
          shield={shield}
          onExtend={() => Shield.extend(30)}
          onEnd={() => Shield.end()}
        />
      </div>
    );

  if (!ended?.interview_id) return null;
  const id = ended.interview_id;
  return (
    <RecapSheet
      open
      meta={`${ended.title} · ${hm(ended.starts_at)}–${hm(Date.now())} · 面试护盾已结束`}
      onSave={async (v) => {
        await Interviews.saveRecap(id, { ...v });
        setEnded(undefined);
      }}
      onLater={() => setEnded(undefined)}
    />
  );
}
