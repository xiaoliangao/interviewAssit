// 资料 · 目标（SET-05、06，原型 r8-profile-target）：每个求职方向一行，当前方向标「当前」。
// 详情列出这个方向填过的目标字段和它的简历母版；「修改」按求职类型给出各自的字段（校招、实习、社招）。
// 字段表来自 internal/profile/contract.go 的 PrefFields；期望到岗、实习时长、每周天数只存在这里。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Target as TargetIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router";
import { ConfirmButton } from "@/components/confirm-button";
import { FieldRow, FieldTable } from "@/components/field-table";
import { Empty, ListDetail, Row, Title } from "@/components/layout";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type PrefField, Profile, type Target, type TargetEdit } from "@/mygo";
import { jobTypeLabel, message, useCatalog } from "./catalog";

const jobTypes = [
  { value: "campus", label: "校招" },
  { value: "intern", label: "实习" },
  { value: "social", label: "社招" },
];

export function useTargets() {
  const targets = useQuery({
    queryKey: ["targets"],
    queryFn: () => Profile.targets(),
    meta: { tables: ["targets", "resume_versions"] },
  });
  const current = useQuery({
    queryKey: ["targets", "current"],
    queryFn: () => Profile.currentTarget(),
    meta: { tables: ["targets", "settings"] },
  });
  return {
    targets: targets.data ?? [],
    current: current.data ?? 0,
    error: targets.error,
  };
}

export function targetSub(t: Target) {
  const year = t.prefs?.graduation_year;
  const years = t.prefs?.years_experience;
  return [
    jobTypeLabel[t.job_type] ?? t.job_type,
    t.job_type === "campus" && year ? `${year} 届` : "",
    t.job_type === "social" && years ? `${years} 年经验` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function TargetTab({
  selected: sel,
  toolbar,
}: {
  selected?: string;
  toolbar: ReactNode;
}) {
  const navigate = useNavigate();
  const { targets, current, error } = useTargets();
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const creating = sel === "new";
  const t = creating
    ? undefined
    : (targets.find((x) => x.id === Number(sel)) ??
      (sel ? undefined : targets[0]));

  return (
    <ListDetail
      hasSelection={!!sel}
      onBack={() => navigate("/profile/target")}
      listToolbar={
        <>
          {toolbar}
          <Button
            variant="icon"
            className="no-drag"
            aria-label="新建方向"
            title="新建方向"
            onClick={() => navigate("/profile/target/new")}
          >
            <Plus />
          </Button>
        </>
      }
      detailToolbar={
        <div ref={setActions} className="no-drag flex items-center gap-2" />
      }
      list={
        targets.length === 0 ? (
          <Empty>
            {error ? (
              `读不到求职方向：${message(error)}`
            ) : (
              <Button
                variant="primary"
                onClick={() => navigate("/profile/target/new")}
              >
                新建方向
              </Button>
            )}
          </Empty>
        ) : (
          <div className="flex flex-col gap-1 pt-2">
            {targets.map((x) => (
              <Row
                key={x.id}
                selected={x.id === t?.id}
                onClick={() => navigate(`/profile/target/${x.id}`)}
                title={x.name}
                sub={targetSub(x)}
                meta={x.id === current ? "当前" : undefined}
              />
            ))}
          </div>
        )
      }
      detail={
        creating ? (
          <NewTarget
            onCreated={(x) => navigate(`/profile/target/${x.id}?edit=1`)}
          />
        ) : t ? (
          <TargetDetail
            key={t.id}
            target={t}
            isCurrent={t.id === current}
            actions={actions}
          />
        ) : (
          <Empty>
            <TargetIcon className="size-6 stroke-[1.5] text-t2" />
          </Empty>
        )
      }
    />
  );
}

function TargetDetail({
  target: t,
  isCurrent,
  actions,
}: {
  target: Target;
  isCurrent: boolean;
  actions: HTMLElement | null;
}) {
  const catalog = useCatalog();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [editing, setEditing] = useState(() => params.has("edit"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fields = (catalog?.pref_fields ?? []).filter((f) =>
    fieldFor(f, t.job_type),
  );

  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["targets"] });
      after?.();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {actions &&
        !editing &&
        createPortal(
          <>
            {!isCurrent && (
              <Button
                variant="text"
                disabled={busy}
                onClick={() => void act(() => Profile.setCurrentTarget(t.id))}
              >
                设为当前
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              修改
            </Button>
          </>,
          actions,
        )}
      {editing ? (
        <TargetForm
          target={t}
          busy={busy}
          onCancel={() => setEditing(false)}
          onSave={(edit) =>
            act(
              () => Profile.updateTarget(t.id, edit),
              () => setEditing(false),
            )
          }
          onArchive={() =>
            act(
              () => Profile.archiveTarget(t.id),
              () => navigate("/profile/target"),
            )
          }
        />
      ) : (
        <>
          <Title meta={targetSub(t)}>{t.name}</Title>
          <FieldTable className="mt-8">
            {fields
              .filter((f) => filled(t.prefs?.[f.key]))
              .map((f) => (
                <FieldRow key={f.key} label={f.label}>
                  {show(f, t.prefs[f.key])}
                </FieldRow>
              ))}
            <FieldRow label="简历母版">
              {t.master_id ? `${t.name} · 母版` : "—"}
            </FieldRow>
          </FieldTable>
        </>
      )}
      {error && <p className="mt-6 mb-0">{error}</p>}
    </div>
  );
}

function NewTarget({ onCreated }: { onCreated: (t: Target) => void }) {
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [jobType, setJobType] = useState("campus");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <form
      className="flex max-w-[480px] flex-col gap-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(undefined);
        try {
          const t = await Profile.createTarget(name.trim(), jobType);
          await client.invalidateQueries({ queryKey: ["targets"] });
          onCreated(t);
        } catch (err) {
          setError(message(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Title>新建方向</Title>
      <FieldTable>
        <FieldRow label="岗位方向">
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="后端开发"
          />
        </FieldRow>
        <FieldRow label="求职类型">
          <Segmented value={jobType} options={jobTypes} onChange={setJobType} />
        </FieldRow>
      </FieldTable>
      {error && <p className="m-0">{error}</p>}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
          创建
        </Button>
      </div>
    </form>
  );
}

export function TargetForm({
  target: t,
  busy,
  onCancel,
  onSave,
  onArchive,
  submitLabel = "保存",
  cancelLabel = "取消",
}: {
  target: Target;
  busy: boolean;
  onCancel?: () => void;
  onSave: (edit: TargetEdit) => void;
  onArchive?: () => void;
  submitLabel?: string;
  cancelLabel?: string;
}) {
  const catalog = useCatalog();
  const [name, setName] = useState(t.name);
  const [jobType, setJobType] = useState<string>(t.job_type);
  const [prefs, setPrefs] = useState<Record<string, unknown>>(() => ({
    ...(t.prefs ?? {}),
  }));
  const fields = (catalog?.pref_fields ?? []).filter((f) =>
    fieldFor(f, jobType),
  );
  const set = (key: string, v: unknown) =>
    setPrefs((p) => {
      const next = { ...p };
      if (v === undefined || v === "" || (Array.isArray(v) && v.length === 0))
        delete next[key];
      else next[key] = v;
      return next;
    });

  return (
    <form
      className="flex max-w-[560px] flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        // 只交这个求职类型的字段；其余的后端也会裁掉
        const keep = Object.fromEntries(
          Object.entries(prefs).filter(([k]) =>
            fields.some((f) => f.key === k),
          ),
        );
        onSave({ name: name.trim(), job_type: jobType, prefs: keep });
      }}
    >
      <FieldTable>
        <FieldRow label="岗位方向">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </FieldRow>
        <FieldRow label="求职类型">
          <Segmented value={jobType} options={jobTypes} onChange={setJobType} />
        </FieldRow>
        {fields.map((f) => (
          <FieldRow key={f.key} label={f.label}>
            <PrefInput
              field={f}
              value={prefs[f.key]}
              onChange={(v) => set(f.key, v)}
            />
          </FieldRow>
        ))}
      </FieldTable>
      <div className="flex items-center justify-end gap-2">
        {onArchive && (
          <span className="mr-auto">
            <ConfirmButton
              label="归档"
              armedLabel="确认归档"
              variant="text"
              disabled={busy}
              onConfirm={async () => onArchive()}
            />
          </span>
        )}
        {onCancel && (
          <Button
            type="button"
            variant="text"
            disabled={busy}
            onClick={onCancel}
          >
            {cancelLabel}
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

function PrefInput({
  field: f,
  value,
  onChange,
}: {
  field: PrefField;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const unit = f.unit ? (
    <span className="flex-none text-t2">{f.unit}</span>
  ) : null;
  switch (f.kind) {
    case "list":
      return (
        <ListInput
          value={Array.isArray(value) ? (value as string[]) : []}
          onChange={onChange}
        />
      );
    case "range": {
      const r = (value ?? {}) as { min?: number; max?: number };
      const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
      const put = (next: { min?: number; max?: number }) =>
        onChange(
          next.min === undefined && next.max === undefined ? undefined : next,
        );
      return (
        <div className="flex items-center gap-2">
          <Input
            className="w-24"
            inputMode="decimal"
            value={r.min ?? ""}
            onChange={(e) => put({ ...r, min: num(e.target.value) })}
            aria-label={`${f.label}下限`}
          />
          <span className="text-t2">–</span>
          <Input
            className="w-24"
            inputMode="decimal"
            value={r.max ?? ""}
            onChange={(e) => put({ ...r, max: num(e.target.value) })}
            aria-label={`${f.label}上限`}
          />
          {unit}
        </div>
      );
    }
    case "number":
      return (
        <div className="flex items-center gap-2">
          <Input
            className="w-24"
            inputMode="decimal"
            value={(value as number | undefined) ?? ""}
            onChange={(e) =>
              onChange(
                e.target.value.trim() === ""
                  ? undefined
                  : Number(e.target.value),
              )
            }
          />
          {unit}
        </div>
      );
    case "date":
    case "month":
      return (
        <Input
          className="w-44"
          type={f.kind}
          value={(value as string | undefined) ?? ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "bool":
      return (
        <Segmented
          value={value === true ? "yes" : value === false ? "no" : ""}
          options={[
            { value: "yes", label: "是" },
            { value: "no", label: "否" },
          ]}
          onChange={(v) => onChange(v === "yes")}
        />
      );
    case "choice":
      return (
        <Segmented
          value={(value as string | undefined) ?? ""}
          options={(f.options ?? []).map((o) => ({ value: o, label: o }))}
          onChange={onChange}
        />
      );
    default:
      return (
        <Input
          value={(value as string | undefined) ?? ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
}

// 多个文字：用顿号、逗号或空格隔开，失焦时整理
function ListInput({
  value,
  onChange,
}: {
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const [text, setText] = useState(value.join("、"));
  const parse = (s: string) =>
    s
      .split(/[、,，;；\s]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  return (
    <Input
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parse(e.target.value));
      }}
      onBlur={() => setText(parse(text).join("、"))}
    />
  );
}

function fieldFor(f: PrefField, jobType: string) {
  return (
    !f.job_types || f.job_types.length === 0 || f.job_types.includes(jobType)
  );
}

function filled(v: unknown) {
  if (v === undefined || v === null || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

function show(f: PrefField, v: unknown): string {
  if (Array.isArray(v)) return v.join("、");
  if (f.kind === "bool") return v ? "是" : "否";
  if (f.kind === "range") {
    const r = v as { min?: number; max?: number };
    const k = f.unit?.startsWith("k");
    const one = (n?: number) =>
      n === undefined ? "" : k ? `${n}k` : String(n);
    const span =
      r.min !== undefined && r.max !== undefined
        ? `${one(r.min)}–${one(r.max)}`
        : one(r.min ?? r.max);
    return k ? span : `${span} ${f.unit ?? ""}`.trim();
  }
  if (f.kind === "number")
    return f.key === "graduation_year"
      ? `${v} 届`
      : `${v} ${f.unit ?? ""}`.trim();
  return String(v);
}
