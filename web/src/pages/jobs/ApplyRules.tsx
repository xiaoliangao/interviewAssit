// 岗位详情 · 投递规则（APP-19、APP-20、APP-27）：投之前的提醒、这家公司的校招志愿规则和内推码。
// 规则从公告里提取，结果进「待处理」由你确认后才生效；内推码在这里直接填。
// 入口在详情「更多」菜单（?edit=referral / ?edit=rules），没有记录时整块不显示。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { useState } from "react";
import { DateField } from "@/components/date-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Applications, type JobDetail, type Rule } from "@/mygo";
import { message } from "@/pages/profile/catalog";

const tables = ["companies", "applications", "jobs"];

export function ApplyRules({ job }: { job: JobDetail }) {
  const reminders = useQuery({
    queryKey: ["before-apply", job.id],
    queryFn: () => Applications.beforeApply(job.id),
    meta: { tables },
  });
  const rules = useQuery({
    queryKey: ["company-rules", job.company_id],
    queryFn: () => Applications.companyRules(job.company_id),
    meta: { tables },
  });
  const referral = useQuery({
    queryKey: ["referral", job.company_id],
    queryFn: () => Applications.getReferral(job.company_id),
    meta: { tables },
  });
  const [params, setParams] = useSearchParams();
  const editing = params.get("edit");
  const done = () => setParams((p) => (p.delete("edit"), p), { replace: true });
  const has = (rules.data?.rules.length ?? 0) > 0 || !!referral.data;

  return (
    <>
      {(reminders.data?.length ?? 0) > 0 && (
        <div className="mt-1 flex flex-col gap-1 text-t2">
          {reminders.data!.map((r) => (
            <div key={r.kind + r.text}>{r.text}</div>
          ))}
        </div>
      )}
      {(has || editing === "referral" || editing === "rules") && (
        <section className="mt-12">
          <h4 className="m-0 mb-2 text-sm font-semibold">投递规则</h4>
          {rules.data?.rules.map((rule, i) => (
            <div key={i} className="py-1">
              <div>{ruleText(rule)}</div>
              <div className="text-t2">「{rule.evidence}」</div>
            </div>
          ))}
          {referral.data && editing !== "referral" && (
            <div className="py-1">
              内推码 <span className="font-mono">{referral.data.code}</span>
              <span className="text-t2">
                {referral.data.source ? ` · ${referral.data.source}` : ""}
                {referral.data.expires_at
                  ? ` · ${ymd(referral.data.expires_at)} 过期`
                  : ""}
              </span>
            </div>
          )}
          {editing === "referral" && (
            <ReferralForm
              companyID={job.company_id}
              initial={referral.data ?? undefined}
              onDone={done}
            />
          )}
          {editing === "rules" && (
            <RulesForm companyID={job.company_id} onDone={done} />
          )}
        </section>
      )}
    </>
  );
}

function ruleText(rule: Rule): string {
  switch (rule.kind) {
    case "max_choices":
      return rule.max ? `最多填报 ${rule.max} 个志愿` : "志愿数量有上限";
    case "lock_others":
      return "投递后锁定该公司的其他岗位";
    default:
      return "其他规则";
  }
}

function ReferralForm({
  companyID,
  initial,
  onDone,
}: {
  companyID: number;
  initial?: { code: string; source: string; expires_at: number };
  onDone: () => void;
}) {
  const client = useQueryClient();
  const [code, setCode] = useState(initial?.code ?? "");
  const [source, setSource] = useState(initial?.source ?? "");
  const [expires, setExpires] = useState(
    initial?.expires_at ? ymd(initial.expires_at, "-") : "",
  );
  const [error, setError] = useState<string>();
  const save = async (clear: boolean) => {
    setError(undefined);
    try {
      if (clear) await Applications.setReferral(companyID, "", "", 0);
      else
        await Applications.setReferral(
          companyID,
          code.trim(),
          source.trim(),
          expires ? new Date(`${expires}T23:59:59`).getTime() : 0,
        );
      await client.invalidateQueries({ queryKey: ["referral", companyID] });
      onDone();
    } catch (e) {
      setError(message(e));
    }
  };
  return (
    <div className="mt-2 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_160px] gap-2">
      <Input
        aria-label="内推码"
        placeholder="内推码"
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <Input
        aria-label="来源"
        placeholder="来源，如学长、公众号"
        value={source}
        onChange={(e) => setSource(e.target.value)}
      />
      <DateField
        aria-label="过期日期"
        placeholder="过期日期"
        value={expires}
        onChange={setExpires}
        clearable
      />
      <div className="col-span-3 flex items-center gap-2">
        <Button
          variant="primary"
          disabled={!code.trim()}
          onClick={() => save(false)}
        >
          保存
        </Button>
        <Button variant="text" onClick={onDone}>
          取消
        </Button>
        {initial && (
          <Button variant="text" className="ml-auto" onClick={() => save(true)}>
            删除内推码
          </Button>
        )}
      </div>
      {error && <div className="col-span-3 text-seal">{error}</div>}
    </div>
  );
}

function RulesForm({
  companyID,
  onDone,
}: {
  companyID: number;
  onDone: () => void;
}) {
  const [url, setURL] = useState("");
  const [text, setText] = useState("");
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState<string>();
  if (queued)
    return (
      <div className="mt-2 text-t2">
        正在从公告提取，完成后在「待处理」中确认
      </div>
    );
  return (
    <div className="mt-2 flex flex-col gap-2">
      <Input
        aria-label="公告网址"
        placeholder="校招公告网址"
        value={url}
        onChange={(e) => setURL(e.target.value)}
      />
      <textarea
        aria-label="公告原文"
        placeholder="或粘贴公告原文"
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="min-h-24 resize-y rounded-lg bg-fill px-3 py-2 outline-none focus-visible:outline-2 focus-visible:outline-t1"
      />
      <div className="flex items-center gap-2">
        <Button
          variant="primary"
          disabled={!url.trim() && !text.trim()}
          onClick={async () => {
            setError(undefined);
            try {
              await Applications.queueCompanyRules(
                companyID,
                url.trim(),
                text.trim(),
              );
              setQueued(true);
            } catch (e) {
              setError(message(e));
            }
          }}
        >
          开始提取
        </Button>
        <Button variant="text" onClick={onDone}>
          取消
        </Button>
      </div>
      {error && <div className="text-seal">{error}</div>}
    </div>
  );
}

function ymd(ms: number, sep = "."): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return [d.getFullYear(), p(d.getMonth() + 1), p(d.getDate())].join(sep);
}
