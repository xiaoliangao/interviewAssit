// 简历（设计「tailor：定制简历」，第 9 步 APP-05、06、07、35；原型 r11/resume、resume-format、resume-overflow）。
// 左边母版和各岗位的定制版；右边预览就是排好的 PDF，叠「和母版不同」的浅灰底和朱红下划线，点一处弹卡片处理；
// 工具栏换版式、定稿。排版时一直显示上一版。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FileText } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useShell } from "@/app/shell-state";
import classic from "@/assets/templates/classic.png";
import modern from "@/assets/templates/modern.png";
import timeline from "@/assets/templates/timeline.png";
import twocol from "@/assets/templates/twocol.png";
import { Avatar, Empty, GroupLabel, ListDetail, Row } from "@/components/layout";
import { type PdfMark, PdfView } from "@/components/pdf-view";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  type LineChange,
  type LineClaim,
  type MarkPosition,
  type PreviewResult,
  Resume as resumeApi,
  type ResumeList,
  type ResumeRow,
} from "@/mygo";
import { message } from "@/pages/profile/catalog";

const tables = ["resume_versions", "applications", "jobs", "targets"];

// 模板缩略图和出处（开源模板的作者，THIRD_PARTY.md）
const templateArt: Record<string, { image: string; source: string }> = {
  twocol: { image: twocol, source: "dyweb" },
  modern: { image: modern, source: "geekplux" },
  classic: { image: classic, source: "hijiangtao" },
  timeline: { image: timeline, source: "liweitianux" },
};

export function Resume() {
  const params = useParams();
  const navigate = useNavigate();
  const list = useQuery({
    queryKey: ["resume", "list"],
    queryFn: () => resumeApi.list(),
    meta: { tables },
  });
  const data = list.data;
  const selected = params.id ? Number(params.id) : data?.master?.id;
  const row = data?.tailored.find((r) => r.id === selected);

  return (
    <ListDetail
      bleed
      hasSelection={!!params.id}
      onBack={() => navigate("/resume")}
      list={<VersionList data={data} selected={selected} pending={list.isPending} />}
      detailToolbar={
        selected ? (
          <Toolbar
            key={selected}
            id={selected}
            row={row}
            master={selected === data?.master?.id}
          />
        ) : null
      }
      detail={
        selected ? (
          <Canvas key={selected} id={selected} row={row} />
        ) : (
          <Empty>{list.isPending ? "" : "尚未建立简历母版"}</Empty>
        )
      }
    />
  );
}

function VersionList({
  data,
  selected,
  pending,
}: {
  data?: ResumeList;
  selected?: number;
  pending: boolean;
}) {
  const navigate = useNavigate();
  if (!data?.master) return <Empty>{pending ? "" : "没有简历"}</Empty>;
  return (
    <>
      <Row
        selected={selected === data.master.id}
        onClick={() => navigate(`/resume/${data.master?.id}`)}
        lead={
          <Avatar>
            <FileText />
          </Avatar>
        }
        title="母版"
        sub={`${data.master.pages} 页`}
        meta={day(data.master.updated_at)}
      />
      {data.tailored.length > 0 && (
        <GroupLabel count={data.tailored.length}>定制版本</GroupLabel>
      )}
      {data.tailored.map((r) => (
        <Row
          key={r.id}
          selected={selected === r.id}
          onClick={() => navigate(`/resume/${r.id}`)}
          lead={<Avatar>{r.company.slice(0, 1)}</Avatar>}
          title={r.title}
          sub={`${r.company} · ${r.frozen ? "已发送" : "草稿"}`}
          meta={day(r.updated_at)}
          owed={r.marks > 0}
        />
      ))}
    </>
  );
}

function day(ms: number) {
  const d = new Date(ms);
  if (d.toDateString() === new Date().toDateString()) return "今天";
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// 预览：排版中每半秒取一次，排好就停；数据变动（resume_versions）也会刷新
function usePreview(id: number) {
  return useQuery({
    queryKey: ["resume", "preview", id],
    queryFn: () => resumeApi.preview(id),
    meta: { tables: ["resume_versions"] },
    refetchInterval: (q) => (q.state.data?.rendering ? 500 : false),
    placeholderData: (prev) => prev,
  });
}

function Toolbar({
  id,
  row,
  master,
}: {
  id: number;
  row?: ResumeRow;
  master: boolean;
}) {
  const client = useQueryClient();
  const preview = usePreview(id).data;
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState(false);
  const frozen = row?.frozen ?? false;
  const open = (row?.marks ?? 0) > 0 || (preview?.marks.length ?? 0) > 0;

  const run = async (f: () => Promise<unknown>) => {
    setNote(undefined);
    try {
      await f();
      await client.invalidateQueries({ queryKey: ["resume"] });
    } catch (e) {
      setNote(message(e));
    }
  };

  const finalize = async () => {
    setBusy(true);
    setNote(undefined);
    try {
      const name = row ? `简历-${row.company}-${row.title}` : "简历";
      const r = await resumeApi.final(id, name);
      setNote(r.ok ? (r.saved_to ? "已定稿并存好" : "已定稿") : r.reasons.join("；"));
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <span className="no-drag mr-auto min-w-0 truncate font-semibold">
        {master ? "母版" : row ? `${row.company} · ${row.title}` : ""}
      </span>
      {note && <span className="mr-2 max-w-80 truncate text-t2" title={note}>{note}</span>}
      {preview && !frozen && <FormatButton id={id} preview={preview} onError={setNote} />}
      {row?.master_updated && !frozen && (
        <Button variant="text" className="no-drag" onClick={() => run(() => resumeApi.syncMaster(id))}>
          同步母版
        </Button>
      )}
      {!master && !frozen && (
        <Button
          variant="primary"
          className="no-drag"
          disabled={open || busy || !preview || preview.rendering}
          title={open ? "请先处理标记" : undefined}
          onClick={finalize}
        >
          定稿
        </Button>
      )}
    </>
  );
}

function FormatButton({
  id,
  preview,
  onError,
}: {
  id: number;
  preview: PreviewResult;
  onError: (s?: string) => void;
}) {
  const client = useQueryClient();
  const templates = useQuery({
    queryKey: ["resume", "templates"],
    queryFn: () => resumeApi.templates(),
    staleTime: Infinity,
  }).data;
  const current = preview.template ?? "classic";
  const pages = preview.page_target ?? 1;
  const name = templates?.find((t) => t.key === current)?.name ?? "";

  const set = async (template: string, target: number) => {
    onError(undefined);
    try {
      await resumeApi.setFormat(id, template, target);
      await client.invalidateQueries({ queryKey: ["resume", "preview", id] });
    } catch (e) {
      onError(message(e));
    }
  };

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          variant="text"
          className="no-drag gap-0.5 pr-2 data-[state=open]:bg-sel data-[state=open]:text-t1"
        >
          {name} · {pages} 页
          <ChevronDown className="size-4 text-t2" />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          aria-label="版式"
          className="z-50 w-[480px] rounded-xl bg-raised p-4 text-t1 shadow-[0_16px_40px_var(--shade),0_0_0_0.5px_var(--edge)] outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <div className="grid grid-cols-4 gap-3" role="radiogroup" aria-label="模板">
            {(templates ?? []).map((t) => {
              const on = t.key === current;
              const art = templateArt[t.key];
              return (
                <button
                  key={t.key}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={!t.available}
                  title={t.available ? undefined : `缺少字体：${t.missing_fonts.join("、")}`}
                  onClick={() => !on && set(t.key, pages)}
                  className="group min-w-0 rounded-md text-center outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1 disabled:opacity-35"
                >
                  {art && (
                    <img
                      src={art.image}
                      alt=""
                      className={cn(
                        "block aspect-[595/842] w-full rounded-[4px] bg-paper",
                        on
                          ? "shadow-[0_0_0_2px_var(--t1)]"
                          : "shadow-[0_0_0_0.5px_var(--edge-strong,rgba(0,0,0,0.14))] group-hover:shadow-[0_0_0_1px_var(--t2)]",
                      )}
                    />
                  )}
                  <span className={cn("mt-2 block", on ? "font-medium text-t1" : "text-t2")}>{t.name}</span>
                  {art && (
                    <span className="block truncate font-mono text-[11px] leading-4 text-t2">
                      {art.source}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="mt-4 flex items-center justify-between pt-4 shadow-[inset_0_0.5px_0_var(--edge)]">
            <span>目标页数</span>
            <Segmented
              value={String(pages)}
              options={[
                { value: "1", label: "1 页" },
                { value: "2", label: "2 页" },
              ]}
              onChange={(v) => set(current, Number(v))}
            />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// 一处标记：浅灰底按行（line_id），朱红下划线按「行 + 闸门 + 词」
type Hit =
  | { kind: "changed"; change: LineChange }
  | { kind: "flag"; mark: MarkPosition; change?: LineChange };

function markID(m: MarkPosition) {
  return `${m.line_id}:${m.finding.gate}:${m.finding.token}`;
}

function Canvas({ id, row }: { id: number; row?: ResumeRow }) {
  const preview = usePreview(id);
  const p = preview.data;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(456);
  const [active, setActive] = useState<{ id: string; top: number; left: number }>();

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // 纸面约占画布七成（原型 456 / 690），不超过 560
    const fit = () => setWidth(Math.round(Math.min(560, Math.max(280, el.clientWidth * 0.7))));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pdf = useMemo(() => (p?.pdf ? fromBase64(p.pdf) : undefined), [p?.pdf]);

  const { marks, hits } = useMemo(() => {
    const marks: PdfMark[] = [];
    const hits = new Map<string, Hit>();
    for (const c of p?.changes ?? []) {
      hits.set(c.line_id, { kind: "changed", change: c });
      for (const r of c.positions)
        marks.push({ id: c.line_id, page: r.page - 1, rect: r.rect as PdfMark["rect"], kind: "changed" });
    }
    for (const m of p?.marks ?? []) {
      const key = markID(m);
      hits.set(key, { kind: "flag", mark: m, change: p?.changes.find((c) => c.line_id === m.line_id) });
      for (const r of m.positions)
        marks.push({ id: key, page: r.page - 1, rect: r.rect as PdfMark["rect"], kind: "flag" });
    }
    return { marks, hits };
  }, [p]);

  const hit = active ? hits.get(active.id) : undefined;
  const frozen = row?.frozen ?? false;
  const overflow =
    p && p.overflow_lines > 0 && p.pages.length > (p.page_target ?? 1) ? p : undefined;

  return (
    <div
      ref={box}
      className="relative min-h-full bg-fill px-6 pt-6 pb-12"
      onPointerDown={(e) => {
        // 点卡片外关掉
        if (!(e.target as HTMLElement).closest("[data-mark-card],[aria-label='待核实'],[aria-label='和母版不同']"))
          setActive(undefined);
      }}
    >
      {overflow && row && <Overflow id={id} preview={overflow} row={row} />}
      {p?.render_error && (
        <div className="mx-auto mb-4 max-w-[600px] rounded-xl bg-raised px-4 py-3 shadow-[0_8px_24px_var(--shade),0_0_0_0.5px_var(--edge)]">
          {p.render_error}
        </div>
      )}
      {!pdf && <Empty>{preview.isPending || p?.rendering ? "" : "暂无预览"}</Empty>}
      <PdfView
        data={pdf}
        width={width}
        marks={frozen ? [] : marks}
        active={active?.id}
        onMark={(markId, at) => {
          const host = box.current?.getBoundingClientRect();
          if (!host) return;
          setActive({ id: markId, top: at.bottom - host.top + 8, left: at.left - host.left });
        }}
      />
      {hit && active && (
        <MarkCard
          key={active.id}
          id={id}
          hit={hit}
          style={{
            top: active.top,
            left: Math.max(16, Math.min(active.left, (box.current?.clientWidth ?? 0) - 416)),
          }}
          onDone={() => setActive(undefined)}
        />
      )}
    </div>
  );
}

function fromBase64(s: string) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const releasable = new Set(["overclaim", "new_number", "new_tech"]);

function reason(m: MarkPosition) {
  const t = m.finding.token;
  switch (m.finding.gate) {
    case "new_number":
    case "new_tech":
      return `${t} 缺少出处`;
    case "overclaim":
      return `「${t}」超出你在这段经历里的参与程度`;
  }
  return m.finding.detail;
}

function MarkCard({
  id,
  hit,
  style,
  onDone,
}: {
  id: number;
  hit: Hit;
  style: React.CSSProperties;
  onDone: () => void;
}) {
  const client = useQueryClient();
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const change = hit.kind === "flag" ? hit.change : hit.change;
  const lineID = hit.kind === "flag" ? hit.mark.line_id : hit.change.line_id;
  const original = change?.original ?? "";
  const text = change?.text ?? "";

  const run = async (f: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await f();
      await client.invalidateQueries({ queryKey: ["resume"] });
      onDone();
    } catch (e) {
      setError(message(e));
    }
  };

  const ref =
    hit.kind === "flag"
      ? { line_id: hit.mark.line_id, gate: hit.mark.finding.gate, token: hit.mark.finding.token }
      : undefined;
  const canRelease = hit.kind === "flag" && releasable.has(hit.mark.finding.gate) && !hit.mark.finding.hard;

  return (
    <div
      data-mark-card
      role="dialog"
      aria-label={hit.kind === "flag" ? "待核实" : "和母版不同"}
      className="absolute z-10 w-[400px] rounded-xl bg-raised p-4 shadow-[0_8px_24px_var(--shade),0_0_0_0.5px_var(--edge)]"
      style={style}
    >
      {(original || text) && (
        <div className="grid grid-cols-[24px_1fr] gap-x-2 gap-y-1">
          {original && (
            <>
              <b className="font-medium text-t2">原</b>
              <span className="text-t2 line-through">{original}</span>
            </>
          )}
          <b className="font-medium text-t2">新</b>
          <span>{text || "（删去）"}</span>
        </div>
      )}
      {hit.kind === "flag" && (
        <div className="mt-3 flex items-center font-medium">
          <span className="mr-2 size-2 flex-none rounded-full bg-seal" />
          {reason(hit.mark)}
        </div>
      )}
      {confirming && ref ? (
        <ConfirmClaim id={id} mark={ref} onDone={onDone} onCancel={() => setConfirming(false)} />
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {canRelease && <Button onClick={() => setConfirming(true)}>属实，补进经历要点</Button>}
          <Button variant="text" onClick={() => run(() => resumeApi.returnOriginal(id, lineID))}>
            {original ? "退回原词" : "删去这行"}
          </Button>
          {canRelease && ref && (
            <Button variant="text" onClick={() => run(() => resumeApi.releaseOnce(id, ref))}>
              仅这次放行
            </Button>
          )}
        </div>
      )}
      {error && <div className="mt-2 text-t2">{error}</div>}
    </div>
  );
}

// 「属实，补进经历要点」：在这一行引用的要点上改，存进资料（出处记为「你确认的」）
function ConfirmClaim({
  id,
  mark,
  onDone,
  onCancel,
}: {
  id: number;
  mark: { line_id: string; gate: string; token: string };
  onDone: () => void;
  onCancel: () => void;
}) {
  const client = useQueryClient();
  const claims = useQuery({
    queryKey: ["resume", "claims", id, mark.line_id],
    queryFn: () => resumeApi.lineClaims(id, mark.line_id),
  }).data;
  const [code, setCode] = useState<string>();
  const [text, setText] = useState<string>();
  const [error, setError] = useState<string>();
  const claim: LineClaim | undefined = claims?.find((c) => c.code === code) ?? claims?.[0];
  const value = text ?? claim?.text ?? "";

  if (claims && claims.length === 0)
    return <div className="mt-4 text-t2">这一行没有引用经历要点，请退回原词或在资料里补充经历。</div>;

  const save = async () => {
    if (!claim) return;
    setError(undefined);
    try {
      await resumeApi.confirmClaim(id, { mark, claim_code: claim.code, text: value });
      await client.invalidateQueries({ queryKey: ["resume"] });
      await client.invalidateQueries({ queryKey: ["profile"] });
      onDone();
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <div className="mt-4">
      {claims && claims.length > 1 && (
        <Segmented
          className="mb-2"
          value={claim?.code ?? ""}
          options={claims.map((c) => ({ value: c.code, label: c.code }))}
          onChange={(v) => {
            setCode(v);
            setText(undefined);
          }}
        />
      )}
      <textarea
        aria-label="经历要点"
        value={value}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        className="block w-full resize-none rounded-lg bg-fill px-3 py-2 outline-none focus-visible:outline-2 focus-visible:outline-t1"
      />
      <div className="mt-3 flex gap-2">
        <Button variant="primary" disabled={!claim || !value.trim()} onClick={save}>
          存进经历
        </Button>
        <Button variant="text" onClick={onCancel}>
          取消
        </Button>
      </div>
      {error && <div className="mt-2 text-t2">{error}</div>}
    </div>
  );
}

function Overflow({ id, preview, row }: { id: number; preview: PreviewResult; row: ResumeRow }) {
  const client = useQueryClient();
  const shell = useShell();
  const target = preview.page_target ?? 1;
  return (
    <div className="sticky top-0 z-[5] mx-auto mb-4 flex max-w-[600px] items-center gap-3 rounded-xl bg-raised py-3 pr-3 pl-4 shadow-[0_8px_24px_var(--shade),0_0_0_0.5px_var(--edge)]">
      <span className="size-2 flex-none rounded-full bg-seal" />
      <span className="min-w-0 flex-1">
        <span className="block">
          排出来 {preview.pages.length} 页，目标 {target} 页
        </span>
        <span className="block text-t2">已收紧到最紧一档，还多 {preview.overflow_lines} 行</span>
      </span>
      <Button
        onClick={() =>
          shell.ask(`把「${row.company} · ${row.title}」这份定制简历删减到 ${target} 页`)
        }
      >
        让助手删减
      </Button>
      {target === 1 && (
        <Button
          variant="text"
          onClick={async () => {
            await resumeApi.setFormat(id, preview.template ?? "classic", 2);
            await client.invalidateQueries({ queryKey: ["resume", "preview", id] });
          }}
        >
          改成 2 页
        </Button>
      )}
    </div>
  );
}
