// 填表面板的网申状态（APP-15～18，原型 r9/browser-submitted、r10/fill-capsule）：网申助手在这一页填到哪了、
// 停下来要你做什么；你在网页上点了提交（或点「我已提交」）后，这里问一次「标为已投递」，确认才冻结快照。
// 11-30 加（ADJ-02、06、07）：网申级别 3 时提交闸门没放行，列出没过的几条；底部是这份网申里 Jev 和大模型各定了几步。
import { useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { type ReactNode, useState } from "react";
import { GroupLabel } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Apply, type ApplyPanel as Panel, type Field, Inbox } from "@/mygo";

const readBackLabel: Record<string, string> = { different: "读回不一致" };

export function ApplyPanel({ panel, onClose }: { panel: Panel; onClose: () => void }) {
  const client = useQueryClient();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const id = panel.application_id;
  const fields = panel.fields ?? [];
  const filled = fields.filter((f) => f.state === "filled").length;

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await f();
      await client.invalidateQueries({ queryKey: ["browser", "apply"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const pages = new Map<number, Field[]>();
  for (const f of fields) pages.set(f.page, [...(pages.get(f.page) ?? []), f]);

  return (
    <aside aria-label="填表" className="flex h-full min-h-0 flex-col shadow-[inset_var(--hair)_0_0_var(--edge)]">
      <div className="drag flex h-14 flex-none items-center gap-2 pr-3 pl-6">
        <span className="min-w-0 flex-1 truncate font-semibold">{[panel.company, panel.title].filter(Boolean).join(" · ") || "网申"}</span>
        {fields.length > 0 && (
          <span className="num font-mono text-xs text-t2">
            {filled} / {fields.length}
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <Status panel={panel} busy={busy} run={run} />
        {[...pages].map(([page, rows]) => (
          <section key={page}>
            <GroupLabel count={rows.length}>第 {page} 页</GroupLabel>
            {rows.map((f, i) => (
              <div key={`${f.label}-${i}`} className="grid h-8 grid-cols-[1fr_auto] items-center gap-2 px-3">
                <span className={cn("min-w-0 truncate", f.state !== "filled" && "text-t2")}>{f.label}</span>
                <FieldMark f={f} />
              </div>
            ))}
          </section>
        ))}
        {error && <p className="mx-3 mt-3 mb-0 text-t2">{error}</p>}
        {panel.decisions && panel.decisions.jev_steps + panel.decisions.model_steps > 0 && (
          <p className="num mx-3 mt-3 mb-0 text-xs leading-4 text-t2">
            Jev 定 {panel.decisions.jev_steps} 步 · 大模型定 {panel.decisions.model_steps} 步
          </p>
        )}
      </div>
      <div className="flex flex-none justify-end gap-2 p-3">
        <Button variant="text" onClick={onClose}>
          收起
        </Button>
        {(panel.status === "ready" || panel.status === "waiting_user") && (
          <Button disabled={busy} onClick={() => run(() => Apply.markSubmitted(id))}>
            我已提交
          </Button>
        )}
      </div>
    </aside>
  );
}

function FieldMark({ f }: { f: Field }) {
  if (f.state === "filled" && f.read_back !== "different") return <Check className="size-4 stroke-[1.5] text-t2" aria-label="已填" />;
  if (f.state === "unsure" || f.read_back === "different")
    return (
      <span className="flex items-center gap-1.5 text-t2">
        <span className="size-1.5 rounded-full bg-seal" />
        {readBackLabel[f.read_back ?? ""] ?? "请核对"}
      </span>
    );
  if (f.state === "yours") return <span className="text-t2">待你填写</span>;
  return <span className="text-t2">—</span>;
}

function Block({ dot, children, actions }: { dot?: boolean; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mx-0 mt-1 mb-2 rounded-xl bg-raised p-3 shadow-[0_0_0_var(--hair)_var(--edge)]">
      <div className="flex items-start gap-2 font-medium">
        {dot && <span className="mt-2 size-2 flex-none rounded-full bg-seal" />}
        <span className="min-w-0">{children}</span>
      </div>
      {actions && <div className="mt-3 flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

function Status({ panel, busy, run }: { panel: Panel; busy: boolean; run: (f: () => Promise<unknown>) => Promise<void> }) {
  const id = panel.application_id;
  switch (panel.status) {
    case "submission_pending":
      return (
        <Block
          dot
          actions={
            <>
              <Button variant="primary" disabled={busy} onClick={() => run(() => Apply.confirmSubmission(id))}>
                标为已投递
              </Button>
              {panel.proposal_id ? (
                <Button variant="text" disabled={busy} onClick={() => run(() => Inbox.reject(panel.proposal_id!))}>
                  不是
                </Button>
              ) : null}
            </>
          }
        >
          {panel.reason === "success_page" ? "检测到投递成功页面" : "确认已经提交"}
          <span className="block font-normal text-t2">将冻结 JD、简历和表单内容</span>
        </Block>
      );
    case "waiting_user":
      return (
        <Block
          dot
          actions={
            panel.reason === "leave_domain" && panel.domain ? (
              <Button disabled={busy} onClick={() => run(() => Apply.approveDomain(id, panel.domain!))}>
                允许访问 {panel.domain}
              </Button>
            ) : (
              <Button disabled={busy} onClick={() => run(() => Apply.resume(id))}>
                继续
              </Button>
            )
          }
        >
          {panel.message || "需要你处理后继续"}
        </Block>
      );
    case "ready":
      if (panel.reason === "submit_gate" && panel.submit_gate) {
        const gate = panel.submit_gate;
        const lines = [...(gate.reasons ?? []), ...(gate.problems ?? [])];
        return (
          <Block dot>
            未自动提交，请核对后在网页上点提交
            <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0 font-normal text-t2">
              {lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </Block>
        );
      }
      return <Block>{panel.message || "已填到提交前，请核对后在网页上点提交"}</Block>;
    case "submission_inflight":
      return <p className="mx-3 my-2 text-t2">{panel.message || "正在核对网申提交结果"}</p>;
    case "complete":
      return (
        <Block>
          <span className="flex items-center gap-2">
            <Check className="size-4 stroke-[1.5]" />
            已记为已投递
          </span>
        </Block>
      );
    default:
      return <p className="mx-3 my-2 text-t2">{panel.message || (panel.page ? `正在填写第 ${panel.page} 页` : "正在打开网申页面")}</p>;
  }
}
