// 资料 · 登记（SET-07）：网申表单要原样照抄的信息，只在本机，加密存，永不发给模型、永不变成记忆。
// 列表两类：个人信息，和每一段教育。身份和联系方式带锁、打码显示，点「显示」才在这里看到原值；
// 「修改」时整组取原值填进输入框。字段表来自 internal/profile/contract.go 的 RegistryFields。
// 12-02：出生日期用选日期（没值时从选年份开始），入学、毕业时间只选年月（存 YYYY-MM），性别、学历点选；其余照旧手填。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GraduationCap, Lock, Plus, User } from "lucide-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { ConfirmButton } from "@/components/confirm-button";
import { DateField, MonthField } from "@/components/date-picker";
import { FieldRow, FieldTable } from "@/components/field-table";
import { Avatar, Empty, ListDetail, Row, Title } from "@/components/layout";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Profile, type RegistryEntry } from "@/mygo";
import { message, useCatalog } from "./catalog";

type Group = {
  id: string;
  title: string;
  sub: string;
  index?: number;
  entries: RegistryEntry[];
};

const eduIndex = (key: string) => Number(/^edu\[(\d+)\]/.exec(key)?.[1] ?? -1);

export function RegistryTab({
  selected: sel,
  toolbar,
}: {
  selected?: string;
  toolbar: ReactNode;
}) {
  const navigate = useNavigate();
  const catalog = useCatalog();
  const list = useQuery({
    queryKey: ["registry"],
    queryFn: () => Profile.registry(),
    meta: { tables: ["registry_fields"] },
  });
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const all = list.data ?? [];

  const personal = all.filter((e) => e.key.startsWith("profile."));
  const groups: Group[] = [
    {
      id: "profile",
      title: "个人信息",
      sub: `已填 ${personal.filter((e) => e.set).length} 项`,
      entries: personal,
    },
  ];
  const eduCount = Math.max(0, ...all.map((e) => eduIndex(e.key) + 1));
  for (let i = 0; i < eduCount; i++) {
    const entries = all.filter((e) => eduIndex(e.key) === i);
    const val = (f: string) =>
      entries.find((e) => e.key.endsWith(`.${f}`) && e.set)?.display;
    groups.push({
      id: `edu${i}`,
      index: i,
      title: val("school") ?? `教育 ${i + 1}`,
      sub: [val("degree"), val("major")].filter(Boolean).join(" · ") || "未填",
      entries,
    });
  }
  // 新加一段教育：后端还没有这一段的键，按字段表在界面上先排出来，保存时写进去
  if (sel === `edu${eduCount}`) {
    groups.push({
      id: sel,
      index: eduCount,
      title: `教育 ${eduCount + 1}`,
      sub: "未填",
      entries: (catalog?.registry_fields ?? [])
        .filter((f) => f.key.startsWith("edu[]."))
        .map((f) => ({
          ...f,
          key: f.key.replace("edu[]", `edu[${eduCount}]`),
          set: false,
          display: "",
          updated_at: null,
        })),
    });
  }
  const current =
    groups.find((g) => g.id === sel) ?? (sel ? undefined : groups[0]);

  return (
    <ListDetail
      hasSelection={!!sel}
      onBack={() => navigate("/profile/registry")}
      listToolbar={
        <>
          {toolbar}
          <Button
            variant="icon"
            className="no-drag"
            aria-label="添加教育经历"
            title="添加教育经历"
            onClick={() => navigate(`/profile/registry/edu${eduCount}`)}
          >
            <Plus />
          </Button>
        </>
      }
      detailToolbar={
        <div ref={setActions} className="no-drag flex items-center gap-2" />
      }
      list={
        list.error ? (
          <Empty>读不到登记信息：{message(list.error)}</Empty>
        ) : (
          <div className="flex flex-col gap-1 pt-2">
            {groups.map((g) => (
              <Row
                key={g.id}
                selected={g.id === current?.id}
                onClick={() => navigate(`/profile/registry/${g.id}`)}
                lead={
                  <Avatar>
                    {g.index === undefined ? <User /> : <GraduationCap />}
                  </Avatar>
                }
                title={g.title}
                sub={g.sub}
              />
            ))}
          </div>
        )
      }
      detail={
        current ? (
          <GroupDetail
            key={current.id}
            group={current}
            actions={actions}
            fresh={current.entries.every((e) => !e.set)}
            onRemoved={() => navigate("/profile/registry")}
          />
        ) : (
          <Empty>
            <User className="size-6 stroke-[1.5] text-t2" />
          </Empty>
        )
      }
    />
  );
}

function GroupDetail({
  group,
  actions,
  fresh,
  onRemoved,
}: {
  group: Group;
  actions: HTMLElement | null;
  fresh: boolean;
  onRemoved: () => void;
}) {
  const client = useQueryClient();
  // 原值只在这一屏的状态里，离开就丢
  const [shown, setShown] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Record<string, string>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const isEdu = group.index !== undefined;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const reveal = (key: string) =>
    run(async () => {
      const v = await Profile.revealRegistry(key);
      setShown((s) => ({ ...s, [key]: v }));
    });

  const startEdit = () =>
    run(async () => {
      const values: Record<string, string> = {};
      for (const e of group.entries)
        values[e.key] = e.set ? await Profile.revealRegistry(e.key) : "";
      setDraft(values);
    });

  const save = () =>
    run(async () => {
      for (const e of group.entries) {
        const next = (draft?.[e.key] ?? "").trim();
        const before = e.set
          ? (shown[e.key] ?? (await Profile.revealRegistry(e.key)))
          : "";
        if (next === before) continue;
        if (next === "") await Profile.deleteRegistry(e.key);
        else await Profile.putRegistry(e.key, next);
      }
      await client.invalidateQueries({ queryKey: ["registry"] });
      setShown({});
      setDraft(undefined);
    });

  // 新加的一段教育直接进修改
  const editing =
    draft ??
    (fresh && isEdu
      ? Object.fromEntries(group.entries.map((e) => [e.key, ""]))
      : undefined);

  return (
    <div>
      {actions &&
        !editing &&
        createPortal(
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void startEdit()}
          >
            修改
          </Button>,
          actions,
        )}
      <Title>{group.index === undefined ? "个人信息" : group.title}</Title>
      {editing ? (
        <form
          className="mt-8 flex max-w-[560px] flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft) setDraft(editing);
            void save();
          }}
        >
          <FieldTable>
            {group.entries.map((e) => (
              <FieldRow key={e.key} label={<Label entry={e} />}>
                <RegistryInput
                  entryKey={e.key}
                  label={e.label}
                  value={editing[e.key] ?? ""}
                  onChange={(v) => setDraft({ ...editing, [e.key]: v })}
                />
              </FieldRow>
            ))}
          </FieldTable>
          {error && <p className="m-0">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            {isEdu && !fresh && (
              <span className="mr-auto">
                <ConfirmButton
                  label="删除这段教育"
                  armedLabel="确认删除"
                  variant="text"
                  disabled={busy}
                  onConfirm={async () => {
                    if (
                      await run(() => Profile.removeEducation(group.index!))
                    ) {
                      await client.invalidateQueries({
                        queryKey: ["registry"],
                      });
                      onRemoved();
                    }
                  }}
                />
              </span>
            )}
            <Button
              type="button"
              variant="text"
              disabled={busy}
              onClick={() =>
                fresh && isEdu ? onRemoved() : setDraft(undefined)
              }
            >
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={busy}>
              保存
            </Button>
          </div>
        </form>
      ) : (
        <>
          <FieldTable className="mt-8">
            {group.entries.map((e) => (
              <FieldRow key={e.key} label={<Label entry={e} />}>
                <span className="flex items-center gap-3">
                  <span
                    className={
                      e.identity && e.set && !(e.key in shown)
                        ? "font-mono"
                        : undefined
                    }
                  >
                    {e.key in shown ? shown[e.key] : e.set ? e.display : "—"}
                  </span>
                  {e.identity && e.set && (
                    <button
                      type="button"
                      className="text-t2 outline-none hover:text-t1 focus-visible:outline-2 focus-visible:outline-t1"
                      disabled={busy}
                      onClick={() =>
                        e.key in shown
                          ? setShown(({ [e.key]: _, ...rest }) => rest)
                          : void reveal(e.key)
                      }
                    >
                      {e.key in shown ? "隐藏" : "显示"}
                    </button>
                  )}
                </span>
              </FieldRow>
            ))}
          </FieldTable>
          {error && <p className="mt-6 mb-0">{error}</p>}
        </>
      )}
    </div>
  );
}

function Label({ entry }: { entry: RegistryEntry }) {
  return (
    <span className="inline-flex items-center gap-1">
      {entry.label}
      {entry.identity && (
        <Lock
          className="size-3.5 stroke-[1.5]"
          aria-label="只用来填表，不发给模型"
        />
      )}
    </span>
  );
}

const choices: Record<string, string[]> = {
  "profile.gender": ["男", "女"],
  "edu[].degree": ["大专", "本科", "硕士", "博士"],
};

// 登记字段的输入：按字段换成选日期、选年月或点选，其余是输入框。教育的键带序号（edu[0].start），按 edu[] 认。
function RegistryInput({
  entryKey,
  label,
  value,
  onChange,
}: {
  entryKey: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const key = entryKey.replace(/^edu\[\d+\]/, "edu[]");
  if (key === "profile.birth_date")
    return (
      <DateField
        className="w-44"
        aria-label={label}
        value={value}
        onChange={onChange}
        startView="years"
        yearsBack={22}
        clearable
      />
    );
  if (key === "edu[].start" || key === "edu[].end")
    return (
      <MonthField
        className="w-44"
        aria-label={label}
        value={value}
        onChange={onChange}
        clearable
      />
    );
  const options = choices[key];
  if (options)
    return (
      <Segmented
        value={value}
        options={options.map((o) => ({ value: o, label: o }))}
        onChange={onChange}
      />
    );
  return (
    <Input
      value={value}
      onChange={(ev) => onChange(ev.target.value)}
      aria-label={label}
    />
  );
}
