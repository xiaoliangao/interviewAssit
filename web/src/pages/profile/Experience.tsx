// 资料 · 经历（SET-04，原型 r4-profile）：每条要点一行，右边是编号；数字还没有出处的标朱红点。
// 详情：正文（没出处的数字朱红下划线）、「添加出处 / 删除该数据」、参与程度、出处、用途。
// 列表顶上是还没处理完的导入（待确认的草稿），点进去是导入界面。添加：导入简历、贴一段文字、访谈。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Award,
  Briefcase,
  Ellipsis,
  FileText,
  Folder,
  GraduationCap,
  Paperclip,
  Plus,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { useShell } from "@/app/shell-state";
import { FieldRow, FieldTable } from "@/components/field-table";
import {
  Avatar,
  Empty,
  GroupLabel,
  ListDetail,
  Row,
  Title,
} from "@/components/layout";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  type Claim,
  type Experience,
  type Import,
  Intake,
  Profile,
} from "@/mygo";
import { message } from "./catalog";

const kindIcon: Record<string, ReactNode> = {
  work: <Briefcase />,
  project: <Folder />,
  award: <Award />,
  education: <GraduationCap />,
};
const kindLabel: Record<string, string> = {
  work: "实习",
  project: "项目",
  award: "获奖",
  education: "教育",
};
const sourceLabel: Record<string, string> = {
  resume: "简历",
  paste: "贴的文字",
  chat: "对话",
  github: "代码仓库",
  upload: "证明材料",
  mock: "模拟面试",
  interview: "面试复盘",
  manual: "手写",
};
const involvement = [
  { value: "lead", label: "主导" },
  { value: "member", label: "参与" },
  { value: "aware", label: "了解" },
];
const INTERVIEW = "我想补充经历，请按访谈的方式一次问我一个问题。";

type Entry = { claim: Claim; exp: Experience };

export function ExperienceTab({
  selected: sel,
  toolbar,
}: {
  selected?: string;
  toolbar: ReactNode;
}) {
  const navigate = useNavigate();
  const shell = useShell();
  const list = useQuery({
    queryKey: ["experiences"],
    queryFn: () => Profile.experiences(),
    meta: {
      tables: [
        "experiences",
        "claims",
        "claim_sources",
        "resume_versions",
        "attachments",
      ],
    },
  });
  const imports = useQuery({
    queryKey: ["imports"],
    queryFn: () => Intake.list(),
    meta: { tables: ["imports"] },
  });
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [error, setError] = useState<string>();

  const entries: Entry[] = (list.data ?? []).flatMap((exp) =>
    exp.claims.map((claim) => ({ claim, exp })),
  );
  const pending = imports.data ?? [];
  const paste = sel === "paste";
  const id = Number(sel);
  const current = paste
    ? undefined
    : (entries.find((e) => e.claim.id === id) ??
      (sel ? undefined : entries[0]));

  const importFile = async () => {
    setError(undefined);
    try {
      const im = await Intake.chooseFile();
      if (im) navigate(`/profile/import/${im.id}`);
    } catch (e) {
      setError(message(e));
    }
  };

  const add = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="icon"
          className="no-drag"
          aria-label="添加经历"
          title="添加经历"
        >
          <Plus />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onSelect={() => void importFile()}>
          导入简历…
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigate("/profile/experience/paste")}
        >
          贴一段文字
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => shell.ask(INTERVIEW)}>
          访谈
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate("/profile/github")}>
          从 GitHub 导入
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <ListDetail
      hasSelection={!!sel}
      onBack={() => navigate("/profile/experience")}
      listToolbar={
        <>
          {toolbar}
          {add}
        </>
      }
      detailToolbar={
        <div ref={setActions} className="no-drag flex items-center gap-2" />
      }
      list={
        <>
          {pending.length > 0 && (
            <section>
              <GroupLabel count={pending.length}>待确认</GroupLabel>
              <div className="flex flex-col gap-1">
                {pending.map((im) => (
                  <Row
                    key={im.id}
                    lead={
                      <Avatar>
                        <FileText />
                      </Avatar>
                    }
                    onClick={() => navigate(`/profile/import/${im.id}`)}
                    title={im.title}
                    sub={importSub(im)}
                    owed={im.status === "draft"}
                  />
                ))}
              </div>
            </section>
          )}
          {entries.length === 0 && pending.length === 0 ? (
            <Empty>
              {list.error ? (
                `读不到经历：${message(list.error)}`
              ) : (
                <div className="flex flex-col items-center gap-3">
                  <Button variant="primary" onClick={() => void importFile()}>
                    导入简历
                  </Button>
                  <div className="flex gap-1">
                    <Button
                      variant="text"
                      onClick={() => navigate("/profile/experience/paste")}
                    >
                      贴一段文字
                    </Button>
                    <Button variant="text" onClick={() => shell.ask(INTERVIEW)}>
                      访谈
                    </Button>
                  </div>
                  {error && <p className="m-0">{error}</p>}
                </div>
              )}
            </Empty>
          ) : (
            <div
              className={
                pending.length > 0
                  ? "mt-4 flex flex-col gap-1"
                  : "flex flex-col gap-1"
              }
            >
              {pending.length > 0 && <GroupLabel>经历</GroupLabel>}
              {entries.map(({ claim, exp }) => (
                <Row
                  key={claim.id}
                  selected={claim.id === current?.claim.id}
                  onClick={() => navigate(`/profile/experience/${claim.id}`)}
                  lead={<Avatar>{kindIcon[exp.kind] ?? <Folder />}</Avatar>}
                  title={claim.title || claim.text}
                  sub={[exp.org, kindLabel[exp.kind]]
                    .filter(Boolean)
                    .join(" · ")}
                  meta={claim.code}
                  owed={claim.has_metric && !claim.backed}
                />
              ))}
            </div>
          )}
        </>
      }
      detail={
        paste ? (
          <PasteForm />
        ) : current ? (
          <ClaimDetail
            key={current.claim.id}
            entry={current}
            actions={actions}
          />
        ) : (
          <Empty>
            <Briefcase className="size-6 stroke-[1.5] text-t2" />
          </Empty>
        )
      }
    />
  );
}

function importSub(im: Import) {
  if (im.status === "reading") return "正在切分";
  if (im.status === "failed") return "未能读取";
  return "待确认";
}

function ClaimDetail({
  entry,
  actions,
}: {
  entry: Entry;
  actions: HTMLElement | null;
}) {
  const { claim, exp } = entry;
  const client = useQueryClient();
  const navigate = useNavigate();
  const [editing, setEditing] = useState<{
    select?: { start: number; end: number };
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["experiences"] });
      after?.();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const unbacked = claim.has_metric && !claim.backed;
  const numbers = (claim.metrics ?? []).map((m) =>
    claim.text.slice(m.start, m.end),
  );
  const said = claim.sources.find(
    (s) => !["upload", "github"].includes(s.kind),
  );
  const files = claim.sources.filter(
    (s) => s.kind === "upload" || s.kind === "github",
  );

  return (
    <div>
      {actions &&
        createPortal(
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="icon"
                aria-label="更多"
                title="更多"
                disabled={busy}
              >
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onSelect={() => setEditing({})}>
                修改
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() =>
                  void act(
                    () => Profile.deleteClaim(claim.id),
                    () => navigate("/profile/experience"),
                  )
                }
              >
                删除
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>,
          actions,
        )}

      {editing ? (
        <ClaimEdit
          claim={claim}
          select={editing.select}
          busy={busy}
          onCancel={() => setEditing(undefined)}
          onSave={(title, text) =>
            act(
              () => Profile.updateClaim(claim.id, { title, text }),
              () => setEditing(undefined),
            )
          }
        />
      ) : (
        <>
          <Title
            meta={[exp.org, exp.title, exp.period].filter(Boolean).join(" · ")}
          >
            {claim.title || claim.code}
          </Title>
          <p className="mt-12 mb-0 max-w-[520px]">
            <Marked
              text={claim.text}
              spans={claim.metrics ?? []}
              seal={unbacked}
            />
          </p>
        </>
      )}

      {unbacked && !editing && (
        <section className="mt-6">
          <div className="flex items-center gap-2 font-semibold">
            <span className="size-2 rounded-full bg-seal" aria-hidden />
            {numbers.map((n) => `「${n}」`).join("")}
            {said ? `来自${sourceLabel[said.kind] ?? said.kind}，` : ""}尚无出处
          </div>
          <div className="mt-3 flex gap-2 pl-4">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void act(() => Profile.addEvidence(claim.id))}
            >
              添加出处
            </Button>
            <Button
              variant="text"
              disabled={busy}
              onClick={() => setEditing({ select: claim.metrics?.[0] })}
            >
              删除该数据
            </Button>
          </div>
        </section>
      )}

      <FieldTable className="mt-12">
        <FieldRow label="参与程度">
          <Segmented
            className="no-drag"
            value={claim.involvement ?? ""}
            options={involvement}
            onChange={(v) =>
              void act(() => Profile.updateClaim(claim.id, { involvement: v }))
            }
          />
        </FieldRow>
        <FieldRow label="出处">
          <div className="flex flex-col gap-1">
            {files.map((s) => (
              <span key={s.id} className="inline-flex items-center gap-1">
                <Paperclip className="size-4 stroke-[1.5] text-t2" />
                {s.name}
              </span>
            ))}
            {claim.sources
              .filter((s) => !files.includes(s))
              .map((s) => (
                <span key={s.id}>
                  {sourceLabel[s.kind] ?? s.kind}
                  {s.name ? ` · ${s.name}` : ""}
                </span>
              ))}
            {claim.sources.length === 0 && "—"}
          </div>
        </FieldRow>
        <FieldRow label="用途">
          {claim.uses > 0 ? `${claim.uses} 份简历` : "—"}
        </FieldRow>
      </FieldTable>
      {error && <p className="mt-6 mb-0">{error}</p>}
    </div>
  );
}

// 正文里的数字：没出处时朱红下划线（「要你决定」），有出处时不加标记
function Marked({
  text,
  spans,
  seal,
}: {
  text: string;
  spans: { start: number; end: number }[];
  seal: boolean;
}) {
  if (!seal || spans.length === 0) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  for (const [i, s] of [...spans].sort((a, b) => a.start - b.start).entries()) {
    if (s.start < at) continue;
    out.push(text.slice(at, s.start));
    out.push(
      <u
        key={i}
        className="decoration-seal decoration-[1.5px] underline-offset-4"
      >
        {text.slice(s.start, s.end)}
      </u>,
    );
    at = s.end;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}

function ClaimEdit({
  claim,
  select,
  busy,
  onCancel,
  onSave,
}: {
  claim: Claim;
  select?: { start: number; end: number };
  busy: boolean;
  onCancel: () => void;
  onSave: (title: string, text: string) => void;
}) {
  const [title, setTitle] = useState(claim.title);
  const [text, setText] = useState(claim.text);
  const area = useRef<HTMLTextAreaElement>(null);
  // 「删除该数据」：进来时选中那个数字，直接按删除或改写
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.focus();
    if (select) el.setSelectionRange(select.start, select.end);
  }, [select]);
  return (
    <form
      className="flex max-w-[520px] flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(title.trim(), text.trim());
      }}
    >
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        aria-label="标题"
      />
      <textarea
        ref={area}
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="正文"
        rows={5}
        className="resize-none rounded-lg bg-fill px-3 py-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="text" disabled={busy} onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
          保存
        </Button>
      </div>
    </form>
  );
}

// 贴一段文字（SET-03）：交给后台切分，切完在导入界面里勾选
function PasteForm() {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <form
      className="flex h-full max-w-[640px] flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(undefined);
        try {
          const im = await Intake.paste(text);
          navigate(`/profile/import/${im.id}`);
        } catch (err) {
          setError(message(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Title>贴一段文字</Title>
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="经历原文"
        className="min-h-60 flex-1 resize-none rounded-lg bg-fill px-4 py-3 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
      />
      {error && <p className="m-0">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="text"
          disabled={busy}
          onClick={() => navigate("/profile/experience")}
        >
          取消
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
          提取
        </Button>
      </div>
    </form>
  );
}
