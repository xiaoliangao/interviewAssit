// 设置 · 模型（LLM-12）：服务商和 key、三档绑定的模型、按任务指定模型和备用模型、单价、本月花费。
// 数据来自 ModelSettings（internal/core/llmcall）。key 只进不出，界面最多看到末 4 位。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Cpu, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Avatar, Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  type ModelRef,
  ModelSettings,
  type Price,
  type ProviderView,
  type SettingsView,
  type TaskView,
} from "@/mygo";
import { money } from "./money";

const tierNames: Record<string, string> = {
  fast: "快",
  standard: "标准",
  strong: "强",
};
const tiers = ["fast", "standard", "strong"] as const;
const kindNames: Record<string, string> = {
  openai: "OpenAI 兼容接口",
  anthropic: "Anthropic",
};
const NONE = "__none__"; // Select 不接受空字符串当值

export function Models() {
  const view = useQuery({
    queryKey: ["settings", "models"],
    queryFn: () => ModelSettings.view(),
    meta: { tables: ["settings", "usage"] },
  });
  const client = useQueryClient();
  const [error, setError] = useState<string>();

  // 改设置：失败把原因显示在页顶；改 secrets.json 的不经过数据库，手动刷新
  const act = async (fn: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["settings", "models"] });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };

  const v = view.data;
  return (
    <div>
      <Title
        meta={
          v &&
          `本月 ¥${v.monthly_cny}${v.monthly_usd_micro > 0 ? ` + ${money(v.monthly_usd_micro, "$")}` : ""} · 上限 ¥${v.limit_cny}`
        }
      >
        模型
      </Title>
      {(error ?? view.error) && (
        <p className="mt-4 mb-0 text-seal">
          {error ?? `读不到设置：${String(view.error)}`}
        </p>
      )}
      {v && (
        <>
          <Providers view={v} act={act} />
          <Tiers view={v} act={act} />
          <Tasks view={v} act={act} />
          <Prices view={v} act={act} />
        </>
      )}
    </div>
  );
}

// 第一次打开的「模型」一步（SET-08）：只要服务商和三档模型，按任务指定和单价留到设置里
export function ModelSetup() {
  const view = useQuery({
    queryKey: ["settings", "models"],
    queryFn: () => ModelSettings.view(),
    meta: { tables: ["settings", "usage"] },
  });
  const client = useQueryClient();
  const [error, setError] = useState<string>();
  const act = async (fn: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["settings", "models"] });
      await client.invalidateQueries({ queryKey: ["onboarding"] });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };
  const v = view.data;
  return (
    <div>
      {error && <p className="mt-4 mb-0 text-seal">{error}</p>}
      {v && (
        <>
          <Providers view={v} act={act} />
          <Tiers view={v} act={act} />
        </>
      )}
    </div>
  );
}

type Act = (fn: () => Promise<unknown>) => Promise<boolean>;

function Providers({ view, act }: { view: SettingsView; act: Act }) {
  const [editing, setEditing] = useState<ProviderView | "new">();
  return (
    <Section title="服务商">
      <div className="mt-3 flex flex-col gap-3">
        {view.providers.map((p) =>
          editing !== "new" && editing?.name === p.name ? (
            <ProviderForm
              key={p.name}
              existing={p}
              act={act}
              onDone={() => setEditing(undefined)}
            />
          ) : (
            <div
              key={p.name}
              className="group grid grid-cols-[36px_1fr_auto] items-center gap-x-3"
            >
              <Avatar>
                <Cpu />
              </Avatar>
              <span className="min-w-0">
                <span className="block font-medium">{p.name}</span>
                <span
                  className={cn(
                    "block truncate",
                    p.blocked ? "text-seal" : "text-t2",
                  )}
                >
                  {p.blocked
                    ? `不可用：${p.block_reason}`
                    : [kindNames[p.kind] ?? p.kind, p.key_hint]
                        .filter(Boolean)
                        .join(" · ")}
                </span>
              </span>
              <span className="flex items-center gap-2">
                {p.blocked ? (
                  <Button
                    size="sm"
                    onClick={() =>
                      act(() => ModelSettings.retryConnection(p.name, ""))
                    }
                  >
                    重试连接
                  </Button>
                ) : (
                  p.key_hint && (
                    <span className="inline-flex items-center gap-1 text-t2">
                      <Check className="size-4 stroke-[1.5]" />
                      已填 key
                    </span>
                  )
                )}
                <Button variant="text" size="sm" onClick={() => setEditing(p)}>
                  修改
                </Button>
              </span>
            </div>
          ),
        )}
        {editing === "new" ? (
          <ProviderForm act={act} onDone={() => setEditing(undefined)} />
        ) : (
          <Button className="self-start" onClick={() => setEditing("new")}>
            <Plus />
            添加服务商
          </Button>
        )}
      </div>
    </Section>
  );
}

function ProviderForm({
  existing,
  act,
  onDone,
}: {
  existing?: ProviderView;
  act: Act;
  onDone: () => void;
}) {
  const [name, setName] = useState(existing?.name ?? "");
  const [kind, setKind] = useState<"openai" | "anthropic">(
    (existing?.kind as "openai" | "anthropic") ?? "openai",
  );
  const [baseURL, setBaseURL] = useState(existing?.base_url ?? "");
  const [key, setKey] = useState("");
  const valid = name.trim() !== "" && (existing || key.trim() !== "");

  return (
    <form
      className="flex flex-col gap-3 rounded-xl bg-fill/60 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        const ok = await act(() =>
          ModelSettings.saveProvider({
            name: name.trim(),
            kind,
            base_url: baseURL.trim(),
            api_key: key.trim(),
          }),
        );
        if (ok) onDone();
      }}
    >
      <Field label="名称">
        <Input
          value={name}
          disabled={!!existing}
          onChange={(e) => setName(e.target.value)}
          placeholder="deepseek"
        />
      </Field>
      <Field label="接口">
        <Segmented
          value={kind}
          onChange={setKind}
          options={[
            { value: "openai", label: "OpenAI 兼容" },
            { value: "anthropic", label: "Anthropic" },
          ]}
        />
      </Field>
      <Field label="地址">
        <Input
          value={baseURL}
          onChange={(e) => setBaseURL(e.target.value)}
          placeholder={
            kind === "anthropic" ? "留空用官方地址" : "https://api.deepseek.com"
          }
          className="font-mono"
        />
      </Field>
      <Field label="Key">
        <Input
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={existing ? "留空保留原来的" : ""}
          className="font-mono"
        />
      </Field>
      <div className="flex gap-2 pl-[72px]">
        <Button type="submit" variant="primary" disabled={!valid}>
          保存
        </Button>
        <Button type="button" variant="text" onClick={onDone}>
          取消
        </Button>
        {existing && (
          <Button
            type="button"
            variant="text"
            className="ml-auto text-seal"
            onClick={async () =>
              (await act(() => ModelSettings.deleteProvider(existing.name))) &&
              onDone()
            }
          >
            删除
          </Button>
        )}
      </div>
    </form>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid grid-cols-[60px_1fr] items-center gap-3">
      <span className="text-t2">{label}</span>
      {children}
    </label>
  );
}

// 服务商 + 模型名：没有模型目录，型号照服务商文档填
function ModelPicker({
  value,
  providers,
  onCommit,
  placeholder = "模型名",
}: {
  value: ModelRef;
  providers: ProviderView[];
  onCommit: (ref: ModelRef) => void;
  placeholder?: string;
}) {
  const [model, setModel] = useState(value.model);
  const commit = (provider: string, name: string) => {
    if (provider === value.provider && name === value.model) return;
    if ((provider === "") !== (name.trim() === "")) return; // 两样都填了才存，或者两样都清空
    onCommit({ provider, model: name.trim() });
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Select
        value={value.provider || NONE}
        onValueChange={(p) =>
          commit(p === NONE ? "" : p, p === NONE ? "" : model)
        }
        disabled={providers.length === 0}
      >
        <SelectTrigger className="w-full">
          <SelectValue placeholder="服务商" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>未设定</SelectItem>
          {providers.map((p) => (
            <SelectItem key={p.name} value={p.name}>
              {p.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        value={model}
        placeholder={placeholder}
        disabled={!value.provider}
        className="font-mono"
        onChange={(e) => setModel(e.target.value)}
        onBlur={() => commit(value.provider, model)}
        onKeyDown={(e) => e.key === "Enter" && commit(value.provider, model)}
      />
    </div>
  );
}

function Tiers({ view, act }: { view: SettingsView; act: Act }) {
  return (
    <Section title="三档">
      <div className="mt-3 grid grid-cols-3 gap-3">
        {tiers.map((tier) => {
          const ref = view.tiers[tier] ?? { provider: "", model: "" };
          return (
            <div
              key={`${tier}:${ref.provider}/${ref.model}`}
              className="flex min-w-0 flex-col gap-2"
            >
              <span className="text-t2">{tierNames[tier]}</span>
              <ModelPicker
                value={ref}
                providers={view.providers}
                onCommit={(next) =>
                  act(() => ModelSettings.setTier(tier, next))
                }
              />
            </div>
          );
        })}
      </div>
    </Section>
  );
}

const CUSTOM = "__custom__";

function Tasks({ view, act }: { view: SettingsView; act: Act }) {
  const [open, setOpen] = useState<string>();
  return (
    <Section title="按任务" aside="本月">
      <div className="mt-2 flex flex-col">
        {view.tasks.map((t) =>
          open === t.task ? (
            <TaskEditor
              key={t.task}
              task={t}
              view={view}
              act={act}
              onDone={() => setOpen(undefined)}
            />
          ) : (
            <TaskRow
              key={t.task}
              task={t}
              act={act}
              onCustom={() => setOpen(t.task)}
            />
          ),
        )}
      </div>
    </Section>
  );
}

function TaskRow({
  task: t,
  act,
  onCustom,
}: {
  task: TaskView;
  act: Act;
  onCustom: () => void;
}) {
  const custom = t.model.model !== "";
  const value = custom ? CUSTOM : t.tier || t.default_tier;
  return (
    <div className="-mx-3 grid h-9 grid-cols-[minmax(0,1fr)_auto_64px] items-center gap-3 rounded-[10px] px-3 transition-colors duration-120 ease-ui hover:bg-hover">
      <button
        type="button"
        className="truncate text-left outline-none"
        onClick={onCustom}
      >
        {t.label}
        {t.fallback.model && (
          <span className="text-t2"> · 备用 {t.fallback.model}</span>
        )}
      </button>
      <Select
        value={value}
        onValueChange={(next) => {
          if (next === CUSTOM) return onCustom();
          void act(() =>
            ModelSettings.setTask(t.task, {
              tier: next === t.default_tier ? undefined : next,
              fallback: t.fallback,
            }),
          );
        }}
      >
        <SelectTrigger
          size="sm"
          className={cn("min-w-20 justify-self-start", custom && "font-mono")}
        >
          <SelectValue>{custom ? t.model.model : tierNames[value]}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {tiers.map((tier) => (
            <SelectItem key={tier} value={tier}>
              {tierNames[tier]}
            </SelectItem>
          ))}
          <SelectItem value={CUSTOM}>指定模型…</SelectItem>
        </SelectContent>
      </Select>
      <span className="num text-right text-[13px] leading-5 text-t2">
        ¥{t.monthly_cny}
      </span>
    </div>
  );
}

function TaskEditor({
  task: t,
  view,
  act,
  onDone,
}: {
  task: TaskView;
  view: SettingsView;
  act: Act;
  onDone: () => void;
}) {
  const [model, setModel] = useState<ModelRef>(t.model);
  const [fallback, setFallback] = useState<ModelRef>(t.fallback);
  return (
    <div className="-mx-3 my-1 flex flex-col gap-3 rounded-xl bg-fill/60 p-3">
      <span className="font-medium">{t.label}</span>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-2">
          <span className="text-t2">指定模型</span>
          <ModelPicker
            value={model}
            providers={view.providers}
            onCommit={setModel}
            placeholder={`留空用「${tierNames[t.tier || t.default_tier]}」档`}
          />
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-t2">备用模型</span>
          <ModelPicker
            value={fallback}
            providers={view.providers}
            onCommit={setFallback}
          />
        </div>
      </div>
      <div className="flex gap-2">
        <Button
          variant="primary"
          onClick={async () => {
            const route = {
              tier: t.tier || undefined,
              model: model.model ? model : undefined,
              fallback: fallback.model ? fallback : undefined,
            };
            if (await act(() => ModelSettings.setTask(t.task, route))) onDone();
          }}
        >
          保存
        </Button>
        <Button variant="text" onClick={onDone}>
          取消
        </Button>
      </div>
    </div>
  );
}

// 单价：每百万 token 的价钱，存成原币种的百万分之一。没填的模型花费记为空，不能跑后台任务。
function Prices({ view, act }: { view: SettingsView; act: Act }) {
  const inUse = new Map<string, ModelRef>();
  const add = (ref?: ModelRef) =>
    ref?.provider &&
    ref.model &&
    inUse.set(`${ref.provider}/${ref.model}`, ref);
  for (const tier of tiers) add(view.tiers[tier]);
  for (const t of view.tasks) {
    add(t.model);
    add(t.fallback);
  }
  if (inUse.size === 0) return null;
  return (
    <Section title="单价" aside="每百万 token">
      <div className="mt-3 flex flex-col gap-4">
        {[...inUse].map(([key, ref]) => (
          <PriceRow
            key={key}
            label={key}
            price={view.prices[key]}
            onSave={(p) => act(() => ModelSettings.setPrice(ref, p))}
          />
        ))}
      </div>
    </Section>
  );
}

const priceFields = [
  ["InputMicroPerMillion", "输入"],
  ["OutputMicroPerMillion", "输出"],
  ["ReadMicroPerMillion", "缓存读"],
  ["WriteMicroPerMillion", "缓存写"],
] as const;

function PriceRow({
  label,
  price,
  onSave,
}: {
  label: string;
  price?: Price;
  onSave: (p: Price) => void;
}) {
  const [currency, setCurrency] = useState(price?.Currency || "CNY");
  const [values, setValues] = useState(
    () =>
      Object.fromEntries(
        priceFields.map(([k]) => [k, price ? String(price[k] / 1e6) : ""]),
      ) as Record<string, string>,
  );
  const save = (nextCurrency = currency) => {
    if (
      priceFields.some(
        ([k]) => values[k] === "" || Number.isNaN(Number(values[k])),
      )
    )
      return;
    onSave({
      Currency: nextCurrency,
      InputMicroPerMillion: Math.round(
        Number(values.InputMicroPerMillion) * 1e6,
      ),
      OutputMicroPerMillion: Math.round(
        Number(values.OutputMicroPerMillion) * 1e6,
      ),
      ReadMicroPerMillion: Math.round(Number(values.ReadMicroPerMillion) * 1e6),
      WriteMicroPerMillion: Math.round(
        Number(values.WriteMicroPerMillion) * 1e6,
      ),
    });
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="truncate font-mono text-[13px]">{label}</span>
        <Segmented
          value={currency}
          onChange={(c) => {
            setCurrency(c);
            save(c);
          }}
          options={[
            { value: "CNY", label: "元" },
            { value: "USD", label: "美元" },
          ]}
        />
      </div>
      <div className="grid grid-cols-4 gap-3">
        {priceFields.map(([k, name]) => (
          <label key={k} className="flex flex-col gap-1">
            <span className="text-xs leading-4 text-t2">{name}</span>
            <Input
              inputMode="decimal"
              value={values[k]}
              className="num"
              onChange={(e) =>
                setValues((v) => ({ ...v, [k]: e.target.value }))
              }
              onBlur={() => save()}
            />
          </label>
        ))}
      </div>
    </div>
  );
}
