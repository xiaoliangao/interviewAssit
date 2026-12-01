// 资料 · 从 GitHub 导入（GH-02～08、COST-10，原型 r6/profile-github）。
// 列表：我的仓库（默认都不勾，GH-02）和上传的项目；勾选组织仓库或疑似公司代码时先提醒（GH-04）。
// 详情：同步 → 预计花费确认后提取（COST-10）→ 提取的要点逐条勾选、每条带出处（GH-07）→「添加 N 条」写成待确认要点；
// 「与资料核对」里对上的已记为出处，没对上的同时进了待处理。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, FileArchive, RefreshCw, ShieldCheck, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { GitHubMark } from "@/components/github-mark";
import { Avatar, Empty, GroupLabel, ListDetail } from "@/components/layout";
import { Sheet } from "@/components/sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { GitHub, type GitHubDraft, type GitHubEstimate, type GitHubRepo } from "@/mygo";
import { message } from "./catalog";

const tables = ["github_repos", "claims", "claim_sources", "tasks", "settings"];

function yuan(micro: number) {
  return `¥${(micro / 1e6).toFixed(2)}`;
}

function size(bytes: number) {
  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function repoSub(r: GitHubRepo) {
  if (r.kind === "upload") return [r.language, size(r.size)].filter(Boolean).join(" · ");
  return [r.language, r.stars > 0 ? `★ ${r.stars}` : "", r.commits > 0 ? `${r.commits} 次提交` : ""]
    .filter(Boolean)
    .join(" · ");
}

export function GitHubImport({ selected }: { selected?: number }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const status = useQuery({ queryKey: ["github", "status"], queryFn: () => GitHub.status(), meta: { tables } });
  const repos = useQuery({ queryKey: ["github", "repos"], queryFn: () => GitHub.repos(), meta: { tables } });
  const [busy, setBusy] = useState<"refresh" | "upload">();
  const [error, setError] = useState<string>();
  const [warn, setWarn] = useState<{ repo: GitHubRepo; text: string; reasons: string[] }>();
  // 草稿里勾掉的要点：工具栏的「添加 N 条」和详情里的勾选框共用；换仓库时清空
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  useEffect(() => setSkipped(new Set()), [selected]);
  const list = repos.data ?? [];
  const mine = list.filter((r) => r.kind === "github");
  const uploads = list.filter((r) => r.kind === "upload");
  const current = list.find((r) => r.id === selected);
  const connected = !!status.data?.connected;
  const open = (id: number) => navigate(`/profile/github/${id}`);
  const refresh = () => client.invalidateQueries({ queryKey: ["github"] });

  // 第一次进来、已连接但本机还没有仓库列表：拉一次
  const empty = connected && repos.isSuccess && mine.length === 0;
  useEffect(() => {
    if (empty) void GitHub.refresh().then(refresh, (e) => setError(message(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [empty]);

  const run = async (kind: "refresh" | "upload") => {
    setBusy(kind);
    setError(undefined);
    try {
      if (kind === "refresh") await GitHub.refresh();
      else {
        const r = await GitHub.upload();
        if (r) open(r.id);
      }
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(undefined);
    }
  };

  const toggle = async (r: GitHubRepo, confirmed = false) => {
    setError(undefined);
    try {
      const res = await GitHub.select(r.id, !r.selected, confirmed);
      if (!res.selected && res.warning) setWarn({ repo: r, text: res.warning, reasons: res.reasons ?? [] });
      await refresh();
    } catch (e) {
      setError(message(e));
    }
  };

  const row = (r: GitHubRepo) => (
    <RepoRow key={r.id} repo={r} active={r.id === selected} onOpen={() => open(r.id)} onToggle={() => void toggle(r)} />
  );

  return (
    <>
      <ListDetail
        hasSelection={!!current}
        onBack={() => navigate("/profile/github")}
        listToolbar={
          <>
            <Button
              variant="icon"
              className="no-drag"
              aria-label="返回经历"
              title="返回经历"
              onClick={() => navigate("/profile/experience")}
            >
              <ChevronLeft />
            </Button>
            <span className="flex min-w-0 flex-1 items-center gap-2 font-semibold">
              <GitHubMark className="size-[18px] flex-none" />
              <span className="truncate">{status.data?.login || "GitHub"}</span>
            </span>
            {connected && (
              <Button
                variant="icon"
                className="no-drag"
                aria-label="刷新仓库列表"
                title="刷新仓库列表"
                disabled={!!busy}
                onClick={() => void run("refresh")}
              >
                <RefreshCw className={cn(busy === "refresh" && "animate-spin")} />
              </Button>
            )}
            <Button
              variant="icon"
              className="no-drag"
              aria-label="上传项目压缩包"
              title="上传项目压缩包"
              disabled={!!busy}
              onClick={() => void run("upload")}
            >
              <Upload />
            </Button>
          </>
        }
        list={
          <>
            {error && <p className="m-0 px-3 pt-2 text-seal">{error}</p>}
            {status.isSuccess && !connected && (
              <div className="flex items-center justify-between px-3 pt-4">
                <span className="text-t2">未连接 GitHub</span>
                <Button variant="secondary" onClick={() => navigate("/settings/connections")}>
                  前往连接
                </Button>
              </div>
            )}
            {mine.length > 0 && (
              <>
                <GroupLabel count={mine.length}>我的仓库</GroupLabel>
                {mine.map(row)}
              </>
            )}
            {uploads.length > 0 && (
              <>
                <GroupLabel count={uploads.length}>上传的项目</GroupLabel>
                {uploads.map(row)}
              </>
            )}
          </>
        }
        detailToolbar={current ? <RepoActions key={current.id} repo={current} skipped={skipped} /> : undefined}
        detail={
          current ? (
            <RepoDetail
              key={current.id}
              repo={current}
              onSelect={(r) => void toggle(r)}
              skipped={skipped}
              onToggle={(i) => setSkipped(flip(skipped, i))}
            />
          ) : (
            <Empty>{null}</Empty>
          )
        }
      />
      <Sheet
        open={!!warn}
        onOpenChange={(o) => !o && setWarn(undefined)}
        title={warn ? `选用 ${warn.repo.name}` : ""}
        actions={
          <>
            <Button variant="text" onClick={() => setWarn(undefined)}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={async () => {
                const r = warn?.repo;
                setWarn(undefined);
                if (r) await toggle(r, true);
              }}
            >
              仍然选用
            </Button>
          </>
        }
      >
        <p className="m-0 mt-3">{warn?.text}</p>
        {warn && warn.reasons.length > 0 && (
          <ul className="m-0 mt-3 flex list-none flex-col gap-1 p-0 text-t2">
            {warn.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
      </Sheet>
    </>
  );
}

function RepoRow({
  repo,
  active,
  onOpen,
  onToggle,
}: {
  repo: GitHubRepo;
  active: boolean;
  onOpen: () => void;
  onToggle: () => void;
}) {
  return (
    <div
      className={cn(
        "grid grid-cols-[24px_minmax(0,1fr)_auto] items-start gap-x-3 rounded-lg p-3 transition-colors duration-120 ease-ui",
        active ? "bg-sel" : "hover:bg-hover",
      )}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={repo.selected}
        aria-label={`选用 ${repo.name}`}
        onClick={onToggle}
        className="mt-0.5 grid size-6 place-items-center rounded-md outline-none focus-visible:outline-2 focus-visible:outline-t1"
      >
        <Tick on={repo.selected} />
      </button>
      <button type="button" onClick={onOpen} className="min-w-0 text-left outline-none">
        <span className="block truncate font-medium">{repo.name}</span>
        <span className="block truncate text-t2">{repoSub(repo)}</span>
      </button>
      <span className="num pt-0.5 text-xs leading-5 text-t2">{repo.year > 0 ? repo.year : ""}</span>
    </div>
  );
}

function Tick({ on }: { on: boolean }) {
  return (
    <span
      className={cn(
        "grid size-4 place-items-center rounded",
        on ? "bg-t1 text-on-ink" : "shadow-[inset_0_0_0_1px_var(--scroll)]",
      )}
    >
      {on && <Check className="size-3 stroke-[2.5]" />}
    </span>
  );
}

// 工具栏：有草稿时「跳过」「添加 N 条」；没有草稿时「同步」「提取要点」（先报价，COST-10）
function RepoActions({ repo, skipped }: { repo: GitHubRepo; skipped: Set<number> }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const draft = useDraft(repo);
  const [quote, setQuote] = useState<GitHubEstimate>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const d = draft.data;
  const chosen = d ? d.claims.filter((c) => !skipped.has(c.index)) : [];
  const working = repo.task === "queued" || repo.task === "running";

  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["github"] });
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(undefined);
    }
  };
  const ask = () => act("estimate", async () => setQuote(await GitHub.estimate(repo.id)));

  return (
    <>
      <span className="flex-1" />
      {error && <span className="no-drag min-w-0 truncate text-seal">{error}</span>}
      {d ? (
        <>
          <Button variant="text" className="no-drag" disabled={!!busy} onClick={() => void act("skip", () => GitHub.skip(repo.id))}>
            跳过
          </Button>
          <Button
            variant="primary"
            className="no-drag"
            disabled={!!busy || chosen.length === 0}
            onClick={() =>
              void act("accept", async () => {
                await GitHub.accept(
                  repo.id,
                  chosen.map((c) => c.index),
                );
                navigate("/profile/experience");
              })
            }
          >
            添加 {chosen.length} 条
          </Button>
        </>
      ) : repo.selected && !working ? (
        <>
          {repo.warning ? (
            <Button
              variant="secondary"
              className="no-drag"
              disabled={!!busy}
              onClick={() =>
                void act("confirm", async () => {
                  await GitHub.select(repo.id, true, true);
                  setQuote(await GitHub.estimate(repo.id));
                })
              }
            >
              仍然读取
            </Button>
          ) : (
            <>
              {repo.kind === "github" && (
                <Button variant="text" className="no-drag" disabled={!!busy} onClick={() => void act("sync", () => GitHub.sync(repo.id))}>
                  {busy === "sync" ? "同步中" : "同步"}
                </Button>
              )}
              {(repo.kind === "upload" || repo.synced_at > 0) && (
                <Button variant="primary" className="no-drag" disabled={!!busy} onClick={() => void ask()}>
                  提取要点
                </Button>
              )}
            </>
          )}
        </>
      ) : null}
      <Sheet
        open={!!quote}
        onOpenChange={(o) => !o && setQuote(undefined)}
        title={`提取 ${repo.name} 的要点`}
        actions={
          <>
            <Button variant="text" onClick={() => setQuote(undefined)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!quote?.can_start}
              onClick={() => {
                setQuote(undefined);
                void act("extract", () => GitHub.extract(repo.id));
              }}
            >
              开始
            </Button>
          </>
        }
      >
        {quote && (
          <dl className="m-0 mt-4 grid grid-cols-[96px_1fr] gap-x-4 gap-y-3">
            <dt className="text-t2">预计花费</dt>
            <dd className="num m-0">{quote.known ? `最多 ${yuan(quote.micro_cny)}` : "模型单价未知"}</dd>
            <dt className="text-t2">本月剩余</dt>
            <dd className="num m-0">{yuan(quote.remaining_micro_cny)}</dd>
            <dt className="text-t2">发送范围</dt>
            <dd className="m-0">README、目录树、提交说明，以及模型挑出的最多 {quote.files} 个文件</dd>
          </dl>
        )}
      </Sheet>
    </>
  );
}

function useDraft(repo: GitHubRepo) {
  return useQuery({
    queryKey: ["github", "draft", repo.id],
    queryFn: () => GitHub.draft(repo.id),
    enabled: repo.has_draft,
    meta: { tables },
  });
}

function RepoDetail({
  repo,
  onSelect,
  skipped,
  onToggle,
}: {
  repo: GitHubRepo;
  onSelect: (r: GitHubRepo) => void;
  skipped: Set<number>;
  onToggle: (index: number) => void;
}) {
  const draft = useDraft(repo);
  const d = repo.has_draft ? draft.data : undefined;
  const working = repo.task === "queued" || repo.task === "running";
  const sub = d
    ? [d.period, d.own_share >= 0 ? `本人提交占 ${Math.round(d.own_share * 100)}%` : ""].filter(Boolean).join(" · ")
    : repo.kind === "github"
      ? repo.synced_at > 0
        ? `同步于 ${new Date(repo.synced_at).toLocaleDateString("zh-CN")}`
        : "尚未同步"
      : size(repo.size);

  return (
    <>
      <div className="flex items-center gap-4">
        <Avatar>{repo.kind === "github" ? <GitHubMark /> : <FileArchive />}</Avatar>
        <div className="min-w-0">
          <h2 className="m-0 truncate text-lg leading-6 font-semibold">{repo.name}</h2>
          <div className="num truncate text-t2">{sub}</div>
        </div>
      </div>

      {repo.error && !working && <p className="m-0 mt-6 text-seal">{repo.error}</p>}
      {repo.warning && !working && <p className="m-0 mt-6">{repo.warning}</p>}

      {!repo.selected && !d && (
        <div className="mt-8 flex items-center justify-between">
          <span className="text-t2">未选用</span>
          <Button variant="secondary" onClick={() => onSelect(repo)}>
            选用
          </Button>
        </div>
      )}

      {working && <p className="m-0 mt-8 text-t2">{repo.progress || "正在提取要点"}</p>}

      {d && <DraftView draft={d} skipped={skipped} onToggle={onToggle} />}
    </>
  );
}

function flip(set: Set<number>, i: number) {
  const next = new Set(set);
  if (next.has(i)) next.delete(i);
  else next.add(i);
  return next;
}

function DraftView({
  draft,
  skipped,
  onToggle,
}: {
  draft: GitHubDraft;
  skipped: Set<number>;
  onToggle: (index: number) => void;
}) {
  const navigate = useNavigate();
  return (
    <>
      <h3 className="m-0 mt-10 text-sm leading-5 font-semibold">提取的要点</h3>
      <div className="mt-2 flex flex-col">
        {draft.claims.map((c) => {
          const on = !skipped.has(c.index);
          return (
            <button
              key={c.index}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => onToggle(c.index)}
              className="grid grid-cols-[24px_minmax(0,1fr)] items-start gap-x-3 rounded-lg py-3 text-left outline-none focus-visible:outline-2 focus-visible:outline-t1"
            >
              <span className="mt-0.5">
                <Tick on={on} />
              </span>
              <span className="min-w-0">
                <span className="block">{c.text}</span>
                <span className="mt-1.5 flex flex-wrap gap-1.5">
                  {c.sources.map((s) => (
                    <span key={s.label} className="rounded-md bg-fill px-2 py-0.5 font-mono text-xs leading-5 text-t2">
                      {s.label}
                    </span>
                  ))}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {draft.checks.length > 0 && (
        <>
          <h3 className="m-0 mt-10 text-sm leading-5 font-semibold">与资料核对</h3>
          <div className="mt-2 flex flex-col">
            {draft.checks.map((c) => (
              <div key={`${c.claim_code}-${c.number}`} className="flex min-h-10 items-center justify-between gap-4 py-1">
                {c.backed ? (
                  <>
                    <span className="min-w-0">
                      「{c.text}」与{c.source}一致，已记为出处
                    </span>
                    <span className="num flex-none text-xs text-t2">{c.claim_code}</span>
                  </>
                ) : (
                  <>
                    <span className="flex min-w-0 items-center gap-2">
                      「{c.number ? c.number : c.text}」在仓库中未找到出处
                      <span className="size-1.5 flex-none rounded-full bg-seal" aria-label="要你决定" />
                    </span>
                    <Button
                      variant="secondary"
                      className="flex-none"
                      onClick={() => navigate(`/profile/experience/${c.claim_id}`)}
                    >
                      补充出处
                    </Button>
                  </>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      <p className="m-0 mt-10 flex items-center gap-2 text-t2">
        <ShieldCheck className="size-4 flex-none stroke-[1.5]" />
        已读取 {draft.files} 个文件和 {draft.commits} 条提交说明
        {draft.secrets > 0 ? `，${draft.secrets} 处密钥已替换为占位符` : ""}
      </p>
    </>
  );
}
