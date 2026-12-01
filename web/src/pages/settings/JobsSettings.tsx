// 设置 · 岗位与打分（JOB-03、08、16）：每天几点采集、BOSS 每天最多读几页、BOSS 搜索条件、校招官网清单、打分权重。
// 权重改了由打分重算全部未归档岗位，每次新增一行、留历史。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useState } from "react";
import { Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type DimensionDef, Jobs, type Query } from "@/mygo";
import { jobTypeLabel, message } from "@/pages/profile/catalog";

export function JobsSettings() {
  const [error, setError] = useState<string>();
  return (
    <div>
      <Title>岗位与打分</Title>
      {error && <p className="mt-4 mb-0 text-seal">{error}</p>}
      <Collect onError={setError} />
      <Queries onError={setError} />
      <Weights onError={setError} />
      <Sites onError={setError} />
    </div>
  );
}

type Props = { onError: (e?: string) => void };

function useRun(onError: Props["onError"], keys: string[][]) {
  const client = useQueryClient();
  return async (f: () => Promise<unknown>) => {
    onError(undefined);
    try {
      await f();
      for (const k of keys) await client.invalidateQueries({ queryKey: k });
      return true;
    } catch (e) {
      onError(message(e));
      return false;
    }
  };
}

function Collect({ onError }: Props) {
  const settings = useQuery({
    queryKey: ["collect", "settings"],
    queryFn: () => Jobs.collectSettings(),
    meta: { tables: ["schedules", "settings"] },
  });
  const run = useRun(onError, [["collect", "settings"]]);
  const [started, setStarted] = useState(false);
  const s = settings.data;
  if (!s) return null;
  return (
    <Section title="采集">
      <div className="mt-3 grid grid-cols-[112px_1fr] items-center gap-x-3 gap-y-3">
        <span className="text-t2">每天</span>
        <span className="flex items-center gap-2">
          <Input
            inputMode="numeric"
            aria-label="采集时间"
            className="num w-20"
            defaultValue={s.schedule.time}
            onBlur={(e) =>
              e.target.value !== s.schedule.time &&
              run(() => Jobs.setCollectTime(e.target.value))
            }
          />
          <Button
            variant="secondary"
            disabled={started}
            onClick={async () => {
              if (await run(() => Jobs.collectNow())) setStarted(true);
            }}
          >
            {started ? "已开始采集" : "立即采集"}
          </Button>
        </span>
        <span className="text-t2">BOSS 每天最多</span>
        <span className="flex items-center gap-2">
          <Input
            inputMode="numeric"
            className="num w-20"
            defaultValue={String(s.daily_pages)}
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (Number.isInteger(n) && n > 0 && n !== s.daily_pages)
                run(() => Jobs.setDailyPages(n));
            }}
          />
          <span className="text-t2">页</span>
        </span>
      </div>
    </Section>
  );
}

const queryLine = (q: Query) =>
  [q.keyword, q.city, q.job_type ? jobTypeLabel[q.job_type] : ""]
    .filter(Boolean)
    .join(" · ");

function Queries({ onError }: Props) {
  const settings = useQuery({
    queryKey: ["collect", "settings"],
    queryFn: () => Jobs.collectSettings(),
    meta: { tables: ["schedules", "settings"] },
  });
  const run = useRun(onError, [["collect", "settings"]]);
  const [draft, setDraft] = useState<Query[] | null>(null);
  const queries = settings.data?.queries ?? [];
  if (!settings.data) return null;
  const edit = draft !== null;
  const rows = draft ?? queries;
  const set = (i: number, q: Partial<Query>) =>
    setDraft(rows.map((r, j) => (j === i ? { ...r, ...q } : r)));
  return (
    <Section
      title="BOSS 搜索条件"
      aside={
        !edit && (
          <Button
            variant="text"
            className="h-7"
            onClick={() => setDraft(queries)}
          >
            修改
          </Button>
        )
      }
    >
      <div className="mt-2 flex flex-col">
        {rows.map((q, i) =>
          edit ? (
            <div key={i} className="flex h-11 items-center gap-2">
              <Input
                className="flex-1"
                value={q.keyword}
                aria-label="关键词"
                onChange={(e) => set(i, { keyword: e.target.value })}
              />
              <Input
                className="w-28"
                value={q.city ?? ""}
                aria-label="城市"
                onChange={(e) => set(i, { city: e.target.value })}
              />
              <Button
                variant="icon"
                aria-label="删除"
                onClick={() => setDraft(rows.filter((_, j) => j !== i))}
              >
                <X />
              </Button>
            </div>
          ) : (
            <div key={i} className="flex h-9 items-center">
              {queryLine(q)}
            </div>
          ),
        )}
        {!edit && rows.length === 0 && (
          <div className="h-9 text-t2">按求职方向自动生成</div>
        )}
      </div>
      {edit && (
        <div className="mt-2 flex justify-between">
          <Button
            variant="text"
            onClick={() =>
              setDraft([
                ...rows,
                { keyword: "", city: "", job_type: rows[0]?.job_type },
              ])
            }
          >
            添加一条
          </Button>
          <span className="flex gap-2">
            <Button variant="text" onClick={() => setDraft(null)}>
              取消
            </Button>
            <Button
              variant="secondary"
              onClick={async () => {
                const clean = rows.filter((q) => q.keyword.trim());
                if (await run(() => Jobs.setQueries(clean))) setDraft(null);
              }}
            >
              保存
            </Button>
          </span>
        </div>
      )}
    </Section>
  );
}

const levels = [
  { value: "0", label: "不计" },
  { value: "1", label: "1" },
  { value: "2", label: "2" },
  { value: "3", label: "3" },
];

function Weights({ onError }: Props) {
  const weights = useQuery({
    queryKey: ["rank", "weights"],
    queryFn: () => Jobs.weights(),
    meta: { tables: ["settings"] },
  });
  const run = useRun(onError, [["rank", "weights"]]);
  const w = weights.data;
  if (!w) return null;
  const level = (key: string) =>
    String(Math.min(3, Math.round(w.weights[key] ?? 1)));
  const set = (key: string, v: string) =>
    run(() => Jobs.setWeights({ ...w.weights, [key]: Number(v) }));
  const group = (title: string, defs: DimensionDef[]) => (
    <Section title={title}>
      <div className="mt-2 grid grid-cols-[112px_auto] items-center gap-x-3 gap-y-2">
        {defs.map((d) => (
          <Row key={d.key} label={d.label}>
            <Segmented
              value={level(d.key)}
              options={levels}
              onChange={(v) => set(d.key, v)}
            />
          </Row>
        ))}
      </div>
    </Section>
  );
  return (
    <>
      {group("简历匹配的权重", w.resume)}
      {group("目标匹配的权重", w.target)}
    </>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <span className="text-t2">{label}</span>
      <span>{children}</span>
    </>
  );
}

function Sites({ onError }: Props) {
  const sites = useQuery({
    queryKey: ["collect", "sites"],
    queryFn: () => Jobs.sites(),
    meta: { tables: ["settings"] },
  });
  const run = useRun(onError, [["collect", "sites"]]);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const list = sites.data ?? [];
  return (
    <Section
      title="校招官网"
      aside={<span className="num">{list.length}</span>}
    >
      <div className="mt-2 flex flex-col">
        {list.map((s) => (
          <div
            key={s.url}
            className="group flex h-9 items-center justify-between gap-3"
          >
            <span className="truncate">{s.name}</span>
            <span className="flex min-w-0 items-center gap-1">
              <span className="num truncate text-xs text-t2">
                {s.url.replace(/^https:\/\//, "")}
              </span>
              <Button
                variant="icon"
                aria-label={`移除${s.name}`}
                className="size-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => run(() => Jobs.removeSite(s.url))}
              >
                <X />
              </Button>
            </span>
          </div>
        ))}
      </div>
      <form
        className="mt-3 flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim() || !url.trim()) return;
          if (
            await run(() =>
              Jobs.addSite({ name: name.trim(), url: url.trim() }),
            )
          ) {
            setName("");
            setUrl("");
          }
        }}
      >
        <Input
          className="w-32"
          value={name}
          placeholder="公司"
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          className="flex-1"
          value={url}
          placeholder="https://"
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button
          type="submit"
          variant="secondary"
          disabled={!name.trim() || !url.trim()}
        >
          添加
        </Button>
      </form>
    </Section>
  );
}
