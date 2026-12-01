// 面试护盾打开时，窗口内容换成这一页（原型 r10/shield，INT-15）：不显示任何别家的消息、卡片和助手。
import { BellOff, EyeOff, MessageSquareOff, Pause, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";

export type ShieldView = {
  title: string;
  starts_at: number;
  until: number;
};

function hm(ms: number) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const effects = [
  { icon: BellOff, text: "通知已静音" },
  { icon: EyeOff, text: "窗口内容已遮挡" },
  { icon: Pause, text: "BOSS 轮询已暂停" },
  { icon: MessageSquareOff, text: "托盘不显示消息内容" },
];

export function ShieldCover({
  shield,
  onExtend,
  onEnd,
}: {
  shield: ShieldView;
  onExtend: () => void;
  onEnd: () => void;
}) {
  return (
    <div className="drag grid h-full place-items-center bg-bg">
      <div className="no-drag flex flex-col items-center">
        <span className="grid size-16 place-items-center rounded-2xl bg-fill">
          <Shield className="size-7" />
        </span>
        <h2 className="mt-5 text-lg leading-6 font-semibold">面试护盾已开启</h2>
        <div className="mt-1 text-t2 tabular-nums">
          {[shield.title, `${hm(shield.starts_at)}–${hm(shield.until)}`].filter(Boolean).join(" · ")}
        </div>
        <div className="mt-8 grid grid-cols-[repeat(2,200px)] gap-x-6 gap-y-2">
          {effects.map(({ icon: Icon, text }) => (
            <div key={text} className="grid h-8 grid-cols-[24px_1fr] items-center gap-2">
              <Icon className="size-[18px] text-t2" />
              <span>{text}</span>
            </div>
          ))}
        </div>
        <div className="mt-8 flex gap-2">
          <Button onClick={onExtend}>延长 30 分钟</Button>
          <Button variant="primary" onClick={onEnd}>
            结束护盾
          </Button>
        </div>
      </div>
    </div>
  );
}
