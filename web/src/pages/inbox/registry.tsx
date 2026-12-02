// 待处理里按卡片种类换详情（第 10～12 步）：进度识别、超期未回复、Offer 收尾、数字没找到出处；12-02 加校招信息、招呼语（改字、换一句）。
// 没列在这里的种类走 Inbox.tsx 里的通用卡片。
import type { JSX } from "react";
import type { Proposal } from "@/mygo";
import { CloseoutCard } from "@/pages/offers/CloseoutCard";
import { CampusCard, campusRowSub } from "./CampusCard";
import { GitHubUnbackedCard, githubRowSub } from "./GitHubCard";
import { GreetingCard, greetingRowSub } from "./GreetingCard";
import { SignalCard, StaleCard } from "./SignalCard";

export type CardViewProps = {
  card: Proposal;
  busy: boolean;
  error?: string;
  // 包一层：转忙、出错显示、成功后刷新待处理列表
  decide: (fn: () => Promise<Proposal>) => Promise<void>;
};

// 列表里第二行：进度类卡片显示「公司 · 岗位」，不显示「任务 #N」
const companyRole = (card: Proposal) => {
  const p = (card.items[0]?.payload ?? {}) as { company?: string; role?: string };
  return [p.company, p.role].filter(Boolean).join(" · ");
};

export const inboxRowSubs: Record<string, (card: Proposal) => string> = {
  "progress.signal": companyRole,
  "progress.stale": companyRole,
  "github.unbacked": githubRowSub,
  "feeds.campus": campusRowSub,
  "outward.greet": greetingRowSub,
  "outreach.draft": greetingRowSub,
};

export const inboxCards: Record<string, (p: CardViewProps) => JSX.Element> = {
  "progress.signal": SignalCard,
  "progress.stale": StaleCard,
  "offers.closeout": CloseoutCard,
  "github.unbacked": GitHubUnbackedCard,
  "feeds.campus": CampusCard,
  "outward.greet": GreetingCard,
  "outreach.draft": GreetingCard,
};
