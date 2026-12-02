// 资料 · 目标（SET-05、06，原型 r8-profile-target）：每个求职方向一行，当前方向标「当前」。
// 详情列出这个方向填过的目标字段和它的简历母版；「修改」按求职类型给出各自的字段（校招、实习、社招）。
// 字段表来自 internal/profile/contract.go 的 PrefFields；期望到岗、实习时长、每周天数只存在这里。
// 详情下面是「相关方向」（12-01 加，REC-05、06）：最多三条，点「新建方向」打开预填好的新建表单，保存即建。
// 12-02：照 BOSS 的选法——方向名称可以从职位类别里选（也能自己写），城市、行业、公司规模从 BOSS 的表里选，
// 硬性排除有常用项也能自己加；到岗时间、毕业时间用选日期浮层，不用系统的日期框。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Target as TargetIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router";
import { ConfirmButton } from "@/components/confirm-button";
import { DateField, MonthField } from "@/components/date-picker";
import { FieldRow, FieldTable } from "@/components/field-table";
import { Empty, ListDetail, Row, Title } from "@/components/layout";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OptionPicker, type Options } from "@/components/option-picker";
import {
  bossCities,
  bossIndustries,
  bossPositions,
  bossScales,
  commonExcludes,
} from "@/data/boss";
import {
  type PrefField,
  Profile,
  Recommendations,
  type Target,
  type TargetEdit,
} from "@/mygo";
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
            onCreated={(x, prefilled) =>
              navigate(`/profile/target/${x.id}${prefilled ? "" : "?edit=1"}`)
            }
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
          <Related target={t} />
        </>
      )}
      {error && <p className="mt-6 mb-0">{error}</p>}
    </div>
  );
}

// 推荐结果随这些表变：方向、岗位、偏好、经历要点、能力档位；缓存写好时发 settings
const recommendTables = [
  "settings",
  "targets",
  "jobs",
  "memories",
  "claims",
  "claim_sources",
  "target_skills",
  "skill_grades",
];

function useRecommendations(source: number, enabled = true) {
  return useQuery({
    queryKey: ["recommendations", source],
    queryFn: () => Recommendations.get({ source_target_id: source }),
    enabled: enabled && source > 0,
    meta: { tables: recommendTables },
  });
}

function Related({ target: t }: { target: Target }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const rec = useRecommendations(t.id);
  const [stale, setStale] = useState(false);
  if (!rec.data && !rec.error) return null;
  // 打开表单前按同一来源重读一次：候选已经不在（数据变了），就只刷新区块
  const open = async (key: string) => {
    setStale(false);
    const fresh = await client.fetchQuery({
      queryKey: ["recommendations", t.id],
      queryFn: () => Recommendations.get({ source_target_id: t.id }),
      staleTime: 0,
    });
    if (!fresh.items.some((x) => x.key === key)) {
      setStale(true);
      return;
    }
    navigate(
      `/profile/target/new?from=${t.id}&key=${encodeURIComponent(key)}`,
    );
  };
  const items = rec.data?.items ?? [];
  return (
    <section className="mt-10">
      <h2 className="m-0 mb-4 text-xs leading-4 font-semibold text-t2">
        相关方向
      </h2>
      {rec.error ? (
        <p className="m-0">读不到相关方向：{message(rec.error)}</p>
      ) : items.length === 0 ? (
        <p className="m-0 text-t2">暂无相关方向</p>
      ) : (
        <div className="flex flex-col gap-6">
          {items.slice(0, 3).map((it) => (
            <div key={it.key} className="grid grid-cols-[1fr_auto] gap-x-4">
              <div className="min-w-0">
                <div className="font-medium">
                  {it.name} · {jobTypeLabel[it.job_type] ?? it.job_type}
                </div>
                {it.shared_skills.length > 0 && (
                  <div className="mt-0.5 text-t2">
                    共用能力：{it.shared_skills.join("、")}
                  </div>
                )}
                {it.reasons.map((r) => (
                  <p key={r} className="mt-1 mb-0">
                    {r}
                  </p>
                ))}
                {it.refs.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {it.refs.slice(0, 3).map((r) => (
                      <button
                        key={`${r.kind}:${r.id}`}
                        type="button"
                        onClick={() =>
                          navigate(
                            r.kind === "job"
                              ? `/jobs/${r.id}`
                              : `/profile/experience/${r.id}`,
                          )
                        }
                        className="rounded-md bg-fill px-2 text-xs leading-6 hover:bg-hover"
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void open(it.key)}
              >
                新建方向
              </Button>
            </div>
          ))}
        </div>
      )}
      {stale && <p className="mt-4 mb-0 text-t2">相关方向已更新</p>}
    </section>
  );
}

function NewTarget({
  onCreated,
}: {
  onCreated: (t: Target, prefilled: boolean) => void;
}) {
  const [params] = useSearchParams();
  const from = Number(params.get("from") ?? 0);
  const key = params.get("key") ?? "";
  const rec = useRecommendations(from, key !== "");
  if (from > 0 && key) {
    if (rec.isLoading) return null;
    const item = rec.data?.items.find((x) => x.key === key);
    if (!item) return <p className="m-0 text-t2">相关方向已更新</p>;
    return (
      <PrefilledTarget
        key={key}
        target={{
          id: 0,
          name: item.prefill.name,
          job_type: item.prefill.job_type,
          prefs: item.prefill.prefs ?? {},
          master_id: 0,
          ordinal: 0,
          created_at: 0,
          updated_at: 0,
        }}
        onCreated={(t) => onCreated(t, true)}
      />
    );
  }
  return <BlankTarget onCreated={(t) => onCreated(t, false)} />;
}

// 从相关方向新建：名称、求职类型和可继承的目标字段已填好，逐项可改；保存时一次建好方向、母版和目标字段
function PrefilledTarget({
  target,
  onCreated,
}: {
  target: Target;
  onCreated: (t: Target) => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div className="flex flex-col gap-6">
      <Title>新建方向</Title>
      <TargetForm
        target={target}
        busy={busy}
        submitLabel="创建"
        onCancel={() => navigate(-1)}
        onSave={async (edit) => {
          setBusy(true);
          setError(undefined);
          try {
            const t = await Profile.createTarget(
              edit.name ?? target.name,
              edit.job_type ?? target.job_type,
              edit.prefs,
            );
            await client.invalidateQueries({ queryKey: ["targets"] });
            onCreated(t);
          } catch (err) {
            setError(message(err));
          } finally {
            setBusy(false);
          }
        }}
      />
      {error && <p className="m-0">{error}</p>}
    </div>
  );
}

function BlankTarget({ onCreated }: { onCreated: (t: Target) => void }) {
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
          const t = await Profile.createTarget(name.trim(), jobType, {});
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
          <DirectionName value={name} onChange={setName} autoFocus />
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
          <DirectionName value={name} onChange={setName} />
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
    case "list": {
      const list = Array.isArray(value) ? (value as string[]) : [];
      const picker = listPickers[f.key];
      return picker ? (
        <OptionPicker
          value={list}
          onChange={onChange}
          options={picker.options}
          custom={picker.custom}
          aria-label={f.label}
        />
      ) : (
        <ListInput value={list} onChange={onChange} />
      );
    }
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
      return (
        <DateField
          className="w-44"
          aria-label={f.label}
          value={(value as string | undefined) ?? ""}
          onChange={onChange}
          clearable
        />
      );
    case "month":
      return (
        <MonthField
          className="w-44"
          aria-label={f.label}
          value={(value as string | undefined) ?? ""}
          onChange={onChange}
          clearable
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

// 有选项表的多选字段：城市、行业、公司规模照 BOSS 的表；硬性排除有常用项，也能自己加
const listPickers: Record<string, { options: Options; custom?: boolean }> = {
  cities: { options: bossCities },
  industries: { options: bossIndustries },
  company_size: { options: bossScales },
  excludes: { options: commonExcludes, custom: true },
};

// 方向名称：自己写，或者点「选职位」从 BOSS 的职位类别里挑一个（大类、小类、职位三列）
function DirectionName({
  value,
  onChange,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <div className="flex items-center gap-2">
      <Input
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="后端开发"
        aria-label="岗位方向"
      />
      <OptionPicker
        multiple={false}
        options={bossPositions}
        value={value.trim() ? [value.trim()] : []}
        onChange={(v) => onChange(v[0] ?? "")}
        aria-label="职位类别"
        trigger={
          <Button type="button" variant="text" className="flex-none">
            选职位
          </Button>
        }
      />
    </div>
  );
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
