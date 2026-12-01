// 设置 · 模型（LLM-12）：服务商和 key、主模型和备用模型（12-01 起不分三档）、按任务另指定、本月调用次数（12-01 起不计费）。
// 数据来自 ModelSettings（internal/core/llmcall）。key 只进不出，界面最多看到末 4 位。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Cpu, Plus } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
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
  type ProviderTest,
  type ProviderView,
  type SettingsView,
  type TaskView,
} from "@/mygo";
import { JevSection, SearchSection, VoiceSection } from "./ModelServices";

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
      <Title meta={v && `本月 ${v.monthly_calls} 次调用`}>模型</Title>
      {(error ?? view.error) && (
        <p className="mt-4 mb-0 text-seal">
          {error ?? `读不到设置：${String(view.error)}`}
        </p>
      )}
      {v && (
        <>
          <Providers view={v} act={act} />
          <MainModel view={v} act={act} />
          <JevSection />
          <SearchSection />
          <VoiceSection />
          <Tasks view={v} act={act} />
        </>
      )}
    </div>
  );
}

// 第一次打开的「模型」一步（SET-08）：只要服务商和主模型，按任务指定留到设置里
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
          <MainModel view={v} act={act} />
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
                {!p.blocked && p.key_hint && (
                  <span className="inline-flex items-center gap-1 text-t2">
                    <Check className="size-4 stroke-[1.5]" />
                    已填 key
                  </span>
                )}
                <TestButton name={p.name} blocked={p.blocked} act={act} />
                <Button variant="text" size="sm" onClick={() => setEditing(p)}>
                  修改
                </Button>
              </span>
              <TestResult name={p.name} />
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

// 测试连接：先读服务商的模型列表（不花 token）；接口不提供列表、或服务商被停用时，退回发一个 1 token 的请求。
// 结果放在 React Query 里（按服务商），行下面显示；模型列表也给主模型、任务的型号输入框做候选。
const testKey = (name: string) => ["settings", "provider-test", name];
const modelsKey = (name: string) => ["settings", "provider-models", name];

function TestButton({ name, blocked, act }: { name: string; blocked: boolean; act: Act }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const result = await ModelSettings.testProvider(name);
      client.setQueryData(testKey(name), result);
      if (result.listed) client.setQueryData(modelsKey(name), result.models);
      if (result.ok && blocked) await act(async () => {}); // 停用解除了，刷新这一行
    } catch (e) {
      client.setQueryData(testKey(name), {
        ok: false, latency_ms: 0, listed: false, models: [], message: e instanceof Error ? e.message : String(e),
      } satisfies ProviderTest);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant={blocked ? "secondary" : "text"} size="sm" disabled={busy} onClick={() => void run()}>
      {busy ? "测试中" : blocked ? "重试连接" : "测试连接"}
    </Button>
  );
}

function latency(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function TestResult({ name }: { name: string }) {
  const result = useQuery<ProviderTest | null>({
    queryKey: testKey(name),
    queryFn: () => null,
    enabled: false,
    initialData: null,
  }).data;
  const [open, setOpen] = useState(false);
  if (!result) return null;
  if (!result.ok) {
    return <p className="col-start-2 col-end-4 mt-1 mb-0 text-seal">{result.message}</p>;
  }
  return (
    <div className="col-start-2 col-end-4 mt-1 flex min-w-0 flex-col gap-1">
      <span className="flex items-center gap-2 text-t2">
        <span className="tabular-nums">
          {["已连接", latency(result.latency_ms), result.listed ? `${result.models.length} 个模型` : "不提供模型列表"].join(" · ")}
        </span>
        {result.listed && result.models.length > 0 && (
          <Button variant="text" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "收起模型列表" : "模型列表"}
          </Button>
        )}
      </span>
      {(result.missing ?? []).length > 0 && (
        <span className="text-seal">不在模型列表里：{result.missing!.join("、")}</span>
      )}
      {open && (
        <ul className="m-0 mt-1 flex max-h-50 list-none flex-wrap gap-1.5 overflow-y-auto rounded-lg bg-fill p-2">
          {result.models.map((m) => (
            <li key={m} className="rounded-md bg-raised px-2 py-0.5 font-mono text-xs leading-5">
              {m}
            </li>
          ))}
        </ul>
      )}
    </div>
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
            kind === "anthropic"
              ? "留空用官方地址"
              : /openrouter/i.test(name)
                ? "https://openrouter.ai/api/v1"
                : "https://api.deepseek.com"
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

// 服务商 + 模型名：型号输入框的候选来自服务商的模型列表（读得到时），读不到就照服务商文档填
// 选型号：先选服务商，再从它的模型列表里挑（输入框带候选，也可以照服务商文档手填）。
// 服务商先记在本地，型号也填了才存；required 时没有「未设定」（主模型不能清空）。
function ModelPicker({
  value,
  providers,
  onCommit,
  placeholder = "模型名",
  required = false,
}: {
  value: ModelRef;
  providers: ProviderView[];
  onCommit: (ref: ModelRef) => void;
  placeholder?: string;
  required?: boolean;
}) {
  const [provider, setProvider] = useState(value.provider);
  const [model, setModel] = useState(value.model);
  const [wanted, setWanted] = useState(false);
  const listId = useId();
  // 型号候选：选了服务商或点进输入框时读一次它的模型列表（不花 token）；读不到就手填
  const models = useQuery({
    queryKey: modelsKey(provider),
    queryFn: () => ModelSettings.providerModels(provider),
    enabled: wanted && provider !== "",
    staleTime: 10 * 60_000,
    retry: false,
  }).data;
  const commit = (nextProvider: string, name: string) => {
    if (nextProvider === value.provider && name.trim() === value.model) return;
    if ((nextProvider === "") !== (name.trim() === "")) return; // 两样都填了才存，或者两样都清空
    onCommit({ provider: nextProvider, model: name.trim() });
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Select
        value={provider || NONE}
        onValueChange={(p) => {
          const next = p === NONE ? "" : p;
          setProvider(next);
          setWanted(next !== "");
          // 换了服务商，原来的型号多半不在新服务商那里：清掉等重新挑
          const name = next === "" || next !== value.provider ? "" : model;
          setModel(name);
          commit(next, name);
        }}
        disabled={providers.length === 0}
      >
        <SelectTrigger className="w-full">
          <SelectValue placeholder="服务商" />
        </SelectTrigger>
        <SelectContent>
          {!required && <SelectItem value={NONE}>未设定</SelectItem>}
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
        disabled={!provider}
        className="font-mono"
        list={models?.length ? listId : undefined}
        onFocus={() => setWanted(true)}
        onChange={(e) => setModel(e.target.value)}
        onBlur={() => commit(provider, model)}
        onKeyDown={(e) => e.key === "Enter" && commit(provider, model)}
      />
      {models && models.length > 0 && (
        <datalist id={listId}>
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      )}
    </div>
  );
}

// 主模型（12-01 改，原「三档」）：助手和所有没另指定的任务都用它；备用在主模型的服务商不可用时接手
function MainModel({ view, act }: { view: SettingsView; act: Act }) {
  return (
    <Section title="主模型">
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div
          key={`main:${view.main.provider}/${view.main.model}`}
          className="flex min-w-0 flex-col gap-2"
        >
          <span className="text-t2">主用</span>
          <ModelPicker
            required
            value={view.main}
            providers={view.providers}
            onCommit={(next) => act(() => ModelSettings.setMain(next))}
          />
        </div>
        <div
          key={`fallback:${view.fallback.provider}/${view.fallback.model}`}
          className="flex min-w-0 flex-col gap-2"
        >
          <span className="text-t2">备用</span>
          <ModelPicker
            value={view.fallback}
            providers={view.providers}
            onCommit={(next) => act(() => ModelSettings.setFallbackModel(next))}
          />
        </div>
      </div>
    </Section>
  );
}

const CUSTOM = "__custom__";
const MAIN = "__main__";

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
  const value = custom ? CUSTOM : MAIN;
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
              fallback: t.fallback.model ? t.fallback : undefined,
            }),
          );
        }}
      >
        <SelectTrigger
          size="sm"
          className={cn("min-w-20 justify-self-start", custom && "font-mono")}
        >
          <SelectValue>{custom ? t.model.model : "主模型"}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={MAIN}>主模型</SelectItem>
          <SelectItem value={CUSTOM}>指定模型…</SelectItem>
        </SelectContent>
      </Select>
      <span className="num text-right text-[13px] leading-5 text-t2">
        {t.monthly_calls} 次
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
            placeholder="留空用主模型"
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
