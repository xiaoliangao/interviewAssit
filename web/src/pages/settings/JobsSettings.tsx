// 设置 · 岗位与打分（JOB-03、08、16）：立即采集、定时采集开关（12-02 默认关，用户要手动触发）、BOSS 每天最多读几个岗位（12-02 改按岗位计：只有打开岗位详情才算，翻列表、打招呼的页面不算）、BOSS 搜索条件、校招官网清单、打分权重。
// 12-02：加「校招信息源」：你订阅的 RSS / Atom（主要是自建仓库 campus-feed 发布的 feed.xml，带校招字段），每 6 小时检查一次，新条目进「岗位 · 校招」。
// 权重改了由打分重算全部未归档岗位，每次新增一行、留历史。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useState } from "react";
import { Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/switch";
import { type DimensionDef, Feeds, Jobs, type Query } from "@/mygo";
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
      <FeedSources onError={setError} />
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
        <span className="text-t2">采集</span>
        <span className="flex items-center gap-3">
          <Button
            variant="secondary"
            disabled={started}
            onClick={async () => {
              if (await run(() => Jobs.collectNow())) setStarted(true);
            }}
          >
            {started ? "已开始采集" : "立即采集"}
          </Button>
          <span className="text-t2">采完直接更新岗位库里的描述、薪资和打分</span>
        </span>
        <span className="text-t2">定时采集</span>
        <span className="flex items-center gap-3">
          <Switch
            label="定时采集"
            checked={s.schedule_enabled}
            onChange={(on) => run(() => Jobs.setCollectSchedule({ enabled: on, time: s.schedule_time }))}
          />
          {s.schedule_enabled ? (
            <>
              <span className="text-t2">每天</span>
              <Input
                key={s.schedule_time}
                inputMode="numeric"
                aria-label="采集时间"
                className="num w-20"
                defaultValue={s.schedule_time}
                onBlur={(e) =>
                  e.target.value !== s.schedule_time &&
                  run(() => Jobs.setCollectSchedule({ enabled: true, time: e.target.value }))
                }
              />
            </>
          ) : (
            <span className="text-t2">关着，只在点「立即采集」时采</span>
          )}
        </span>
        <span className="text-t2">BOSS 每天最多读</span>
        <span className="flex items-center gap-2">
          <Input
            inputMode="numeric"
            className="num w-20"
            defaultValue={String(s.daily_jobs)}
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (Number.isInteger(n) && n > 0 && n !== s.daily_jobs)
                run(() => Jobs.setDailyJobs(n));
            }}
          />
          <span className="text-t2">个岗位</span>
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

const ago = (ms: number) => {
  if (!ms) return "还没检查过";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${d.toDateString() === new Date().toDateString() ? "今天" : `${p(d.getMonth() + 1)}-${p(d.getDate())}`} ${hm} 检查`;
};

function FeedSources({ onError }: Props) {
  const sources = useQuery({
    queryKey: ["feed-sources"],
    queryFn: () => Feeds.sources(),
    meta: { tables: ["feed_sources"] },
  });
  const run = useRun(onError, [["feed-sources"]]);
  const [url, setUrl] = useState("");
  const [checking, setChecking] = useState(false);
  const list = sources.data ?? [];
  return (
    <Section
      title="校招信息源"
      aside={
        <Button
          variant="text"
          className="h-7"
          disabled={checking}
          onClick={async () => {
            if (await run(() => Feeds.checkNow())) setChecking(true);
          }}
        >
          {checking ? "已开始检查" : "立即检查"}
        </Button>
      }
    >
      <div className="mt-2 flex flex-col">
        {list.map((s) => (
          <div key={s.id} className="group flex min-h-11 items-center gap-3 py-1">
            <span className="min-w-0 flex-1">
              <span className="block truncate">{s.name || s.url}</span>
              <span className={s.last_error ? "block truncate text-xs text-seal" : "block truncate text-xs text-t2"}>
                {s.last_error || [s.url.replace(/^https?:\/\//, ""), ago(s.checked_at)].join(" · ")}
              </span>
            </span>
            <Button
              variant="icon"
              aria-label={`移除${s.name || s.url}`}
              className="size-7 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              onClick={() => run(() => Feeds.removeSource(s.id))}
            >
              <X />
            </Button>
            <Switch
              checked={s.enabled}
              label={`${s.enabled ? "停用" : "启用"}${s.name || s.url}`}
              onChange={(on) => run(() => Feeds.setEnabled(s.id, on))}
            />
          </div>
        ))}
      </div>
      <form
        className="mt-3 flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!url.trim()) return;
          if (await run(() => Feeds.addSource(url.trim()))) setUrl("");
        }}
      >
        <Input
          className="flex-1"
          value={url}
          placeholder="RSS 或 Atom 地址"
          aria-label="RSS 或 Atom 地址"
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button type="submit" variant="secondary" disabled={!url.trim()}>
          添加
        </Button>
      </form>
    </Section>
  );
}
