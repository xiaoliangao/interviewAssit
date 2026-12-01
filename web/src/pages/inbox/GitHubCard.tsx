// 「数字没找到出处」（GH-07）：从 GitHub 仓库核对资料时，要点里的数字在仓库里找不到依据。
// 「补充出处」跳到这条要点；补上可作证的出处（证明材料或仓库）后点「已补充」完成；「忽略」关掉。
import { useNavigate } from "react-router";
import { GitHubMark } from "@/components/github-mark";
import { Title } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { GitHub, Inbox as InboxApi, type Proposal } from "@/mygo";
import type { CardViewProps } from "./registry";

type Payload = {
  claim_id?: number;
  claim_code?: string;
  text?: string;
  missing_numbers?: string[];
  repo_name?: string;
};

const pad = (n: number) => String(n).padStart(2, "0");
function when(ms: number) {
  const d = new Date(ms);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

export const githubRowSub = (card: Proposal) => ((card.items[0]?.payload ?? {}) as Payload).repo_name ?? "";

// 要点原文里把没找到出处的数字标出来
function Marked({ text, numbers }: { text: string; numbers: string[] }) {
  if (numbers.length === 0) return <>{text}</>;
  const pattern = new RegExp(`(${numbers.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`);
  return (
    <>
      {text.split(pattern).map((part, i) =>
        numbers.includes(part) ? (
          <span key={i} className="font-semibold underline decoration-seal decoration-2 underline-offset-4">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

export function GitHubUnbackedCard({ card, busy, error, decide }: CardViewProps) {
  const navigate = useNavigate();
  const p = (card.items[0]?.payload ?? {}) as Payload;
  const numbers = p.missing_numbers ?? [];
  const pending = card.status === "pending";

  return (
    <div>
      <div className="flex items-center gap-4">
        <span className="grid size-12 flex-none place-items-center rounded-xl bg-fill text-t2">
          <GitHubMark className="size-5" />
        </span>
        <Title meta={[p.repo_name, when(card.created_at)].filter(Boolean).join(" · ")}>{card.title}</Title>
      </div>
      <div className="mt-8 grid grid-cols-[96px_minmax(0,1fr)] items-baseline gap-4">
        <span className="text-t2">要点</span>
        <div className="min-w-0">
          <span className="num mr-2 text-t2">{p.claim_code}</span>
          <Marked text={p.text ?? ""} numbers={numbers} />
        </div>
        <span className="text-t2">未找到出处</span>
        <div className="num">{numbers.join("、")}</div>
      </div>
      {pending ? (
        <div className="mt-8 flex gap-2">
          <Button variant="primary" disabled={busy} onClick={() => p.claim_id && navigate(`/profile/experience/${p.claim_id}`)}>
            补充出处
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void decide(() => GitHub.acceptUnbacked(card.id, card.updated_at))}
          >
            已补充
          </Button>
          <Button variant="text" disabled={busy} onClick={() => void decide(() => InboxApi.reject(card.id))}>
            忽略
          </Button>
        </div>
      ) : (
        <p className="mt-8 mb-0 text-t2">
          {card.items[0]?.result?.message ?? (card.status === "rejected" ? "已忽略" : "已补充出处")}
        </p>
      )}
      {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
    </div>
  );
}
