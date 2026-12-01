// 「待处理」里的接受 Offer 收尾卡片（PRG-21，原型 r7/offer-accept）：和 Offer 对比页的弹出表单同一份内容。
// 同意之后卡片离开待处理，跳到 Offer 对比页看每条的结果、复制邮件草稿。
import { useNavigate } from "react-router";
import { Title } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Inbox } from "@/mygo";
import type { CardViewProps } from "@/pages/inbox/registry";
import { CloseoutBody, CloseoutScope, planOf, useCloseoutDraft } from "./closeout";

export function CloseoutCard({ card, busy, error, decide }: CardViewProps) {
  const navigate = useNavigate();
  const draft = useCloseoutDraft(card);
  const plan = planOf(card);
  return (
    <div className="max-w-[560px]">
      <Title>{card.title}</Title>
      <CloseoutScope card={card} />
      <CloseoutBody card={card} draft={draft} />
      <div className="mt-6 flex gap-2">
        <Button
          variant="primary"
          disabled={busy}
          onClick={() =>
            decide(async () => {
              const decided = await Inbox.approve(card.id, { updated_at: card.updated_at, edits: draft.edits() });
              navigate(`/offers?plan=${plan}`);
              return decided;
            })
          }
        >
          {busy ? "处理中" : "确认接受"}
        </Button>
        <Button variant="text" disabled={busy} onClick={() => decide(() => Inbox.reject(card.id))}>
          不接受
        </Button>
      </div>
      {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
    </div>
  );
}
