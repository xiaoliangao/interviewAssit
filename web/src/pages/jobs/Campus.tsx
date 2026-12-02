// 岗位 · 校招（12-02，B-campus-feed1）：信息源里的校招条目（自建 campus-feed 的 RSS 和你加的其他订阅）。
// 像黄页那样按类型、届别、学历、企业性质、行业、地点筛，默认只看和当前方向相关的、不含「不考虑」的。
// 详情里可以把网申入口加进校招官网清单、截止日期加进日程、从网申公告提取校招规则；链接在 App 的浏览器里打开。
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { SlidersHorizontal, X } from "lucide-react";
import { Popover } from "radix-ui";
import { type ReactNode, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Avatar, Empty, ListDetail, SearchBox } from "@/components/layout";
import { OptionPicker } from "@/components/option-picker";
import { Segmented } from "@/components/segmented";
import { Switch } from "@/components/switch";
import { Button } from "@/components/ui/button";
import { VirtualRows } from "@/components/virtual-rows";
import { cn } from "@/lib/utils";
import { type Actions, type Facet, Feeds, type FeedsFilter, Jobs as jobsApi, type Post } from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { JobsViews } from "./views";

const tables = ["feed_posts", "feed_facets", "feed_sources"];
const PAGE = 100;

// 筛选项：键和 Feeds.posts 的筛选字段、Feeds.facets 的 field 同名
const facetFields = [
  { key: "job_type", label: "类型" },
  { key: "cohort", label: "届别" },
  { key: "degree", label: "学历" },
  { key: "ownership", label: "企业性质" },
  { key: "industry", label: "行业" },
  { key: "location", label: "地点" },
] as const;
type FacetKey = (typeof facetFields)[number]["key"];

const states = [
  { value: "", label: "全部" },
  { value: "new", label: "新" },
  { value: "handled", label: "已处理" },
  { value: "dismissed", label: "不考虑" },
];

export function Campus() {
  const params = useParams();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FeedsFilter>({ only_relevant: true });
  const [limit, setLimit] = useState(PAGE);
  const list = useQuery({
    queryKey: ["feed-posts", query, filter, limit],
    queryFn: () => Feeds.posts({ ...filter, keyword: query.trim() || undefined, limit }),
    meta: { tables },
    placeholderData: keepPreviousData,
  });
  const items = list.data?.items ?? [];
  const selected = params.id ? Number(params.id) : items[0]?.id;
  const open = (id: number) => navigate(`/jobs/campus/${id}`);
  const change = (next: FeedsFilter) => {
    setFilter(next);
    setLimit(PAGE);
  };

  return (
    <ListDetail
      hasSelection={!!params.id}
      onBack={() => navigate("/jobs/campus")}
      listToolbar={
        <>
          <SearchBox value={query} onChange={setQuery} />
          <JobsViews value="campus" />
          <Filters filter={filter} onChange={change} />
        </>
      }
      list={
        items.length === 0 ? (
          <Empty>{list.isPending ? "" : filter.only_relevant ? "没有和当前方向相关的条目" : "没有条目"}</Empty>
        ) : (
          <>
            <VirtualRows
              items={items}
              render={(p) => <PostRow key={p.id} post={p} selected={p.id === selected} onOpen={() => open(p.id)} />}
            />
            {list.data?.has_more && (
              <div className="flex justify-center py-2">
                <Button variant="text" onClick={() => setLimit((l) => l + PAGE)}>
                  显示更多
                </Button>
              </div>
            )}
          </>
        )
      }
      detail={selected ? <PostView key={selected} id={selected} /> : <Empty>{list.isPending ? "" : "未选择条目"}</Empty>}
      detailToolbar={selected ? <PostActions id={selected} /> : null}
    />
  );
}

// 筛选浮层：每项从已有取值里单选，「只看相关」默认开
function Filters({ filter, onChange }: { filter: FeedsFilter; onChange: (f: FeedsFilter) => void }) {
  const facets = useQuery({ queryKey: ["feed-facets"], queryFn: () => Feeds.facets(), meta: { tables } }).data ?? [];
  const values = (key: FacetKey) =>
    facets
      .filter((f: Facet) => f.field === key && f.value)
      .sort((a, b) => b.count - a.count)
      .map((f) => f.value);
  const active = facetFields.filter((f) => filter[f.key]).length + (filter.state ? 1 : 0);
  const set = (patch: Partial<FeedsFilter>) => onChange({ ...filter, ...patch });

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="icon" aria-label="筛选" title="筛选" className="no-drag relative flex-none">
          <SlidersHorizontal />
          {active > 0 && (
            <span className="num absolute -top-0.5 -right-0.5 grid size-4 place-items-center rounded-full bg-t1 text-[10px] text-on-ink">
              {active}
            </span>
          )}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={4}
          collisionPadding={16}
          className="z-50 w-[340px] rounded-xl bg-raised p-4 text-sm text-t1 shadow-[0_8px_24px_var(--shade),0_0_0_var(--hair)_var(--edge)] outline-none"
        >
          <div className="grid grid-cols-[72px_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
            <span className="text-t2">只看相关</span>
            <Switch
              checked={!!filter.only_relevant}
              onChange={(on) => set({ only_relevant: on })}
              label="只看和当前方向相关的"
            />
            <span className="text-t2">状态</span>
            <Segmented value={filter.state ?? ""} options={states} onChange={(v) => set({ state: v || undefined })} />
            {facetFields.map((f) => (
              <FilterRow key={f.key} label={f.label} value={filter[f.key]} onClear={() => set({ [f.key]: undefined })}>
                <OptionPicker
                  aria-label={f.label}
                  multiple={false}
                  placeholder="不限"
                  options={values(f.key)}
                  value={filter[f.key] ? [filter[f.key]!] : []}
                  onChange={(v) => set({ [f.key]: v[0] })}
                />
              </FilterRow>
            ))}
          </div>
          {active > 0 && (
            <div className="mt-3 flex justify-end">
              <Button
                variant="text"
                onClick={() => onChange({ only_relevant: filter.only_relevant })}
              >
                清除筛选
              </Button>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function FilterRow({
  label,
  value,
  onClear,
  children,
}: {
  label: string;
  value?: string;
  onClear: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <span className="text-t2">{label}</span>
      <span className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1">{children}</span>
        {value && (
          <Button variant="icon" aria-label={`不限${label}`} className="size-7 flex-none" onClick={onClear}>
            <X />
          </Button>
        )}
      </span>
    </>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
// 截止：今年的写「12-15 截止」，跨年写全；没有日期就照原文（「招满即止」）
function deadlineText(p: Pick<Post, "deadline" | "deadline_raw">) {
  if (!p.deadline) return p.deadline_raw;
  const [y, m, d] = p.deadline.split("-");
  return `${y === String(new Date().getFullYear()) ? "" : `${y}-`}${m}-${d} 截止`;
}

const name = (p: Post) => p.company || p.title || "未命名";

function PostRow({ post, selected, onOpen }: { post: Post; selected: boolean; onOpen: () => void }) {
  const sub = post.company
    ? [post.position, post.job_type, post.location].filter(Boolean).join(" · ")
    : hostOf(post.link);
  return (
    <button
      type="button"
      aria-selected={selected}
      onClick={onOpen}
      className={cn(
        "grid w-full grid-cols-[36px_1fr_auto] items-center gap-x-3 rounded-lg p-3 text-left outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
        selected ? "bg-sel" : "hover:bg-hover",
        (post.state === "handled" || post.state === "dismissed") && "text-t2",
      )}
    >
      <Avatar>{name(post).slice(0, 1)}</Avatar>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 font-medium">
          <span className="truncate">{name(post)}</span>
          {post.state === "new" && <span aria-label="新" className="size-1.5 flex-none rounded-full bg-t1" />}
        </span>
        <span className="block truncate text-t2">{sub}</span>
      </span>
      <span className="num text-xs text-t2">{deadlineText(post)}</span>
    </button>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

// 网申入口是招聘网站才能进官网清单（和后端同一条约束）：只收公开 https，公众号文章、BOSS、邮箱不算
export function careersURL(url: string) {
  return /^https:\/\//.test(url) && !/mp\.weixin\.qq\.com|zhipin\.com/.test(url) && !/邮箱|@/.test(url);
}

const openURL = (url: string) => jobsApi.openSource(url);

function usePost(id: number) {
  return useQuery({ queryKey: ["feed-post", id], queryFn: () => Feeds.post(id), meta: { tables } });
}

function PostView({ id }: { id: number }) {
  const post = usePost(id);
  if (!post.data) return <Empty>{post.isError ? message(post.error) : ""}</Empty>;
  return <PostBody post={post.data} />;
}

const relevance: Record<string, string> = { yes: "和当前方向相关", no: "和当前方向不相关", unknown: "相关性未知" };
const stateLabel: Record<string, string> = { new: "新", seen: "已看", handled: "已处理", dismissed: "不考虑" };

function PostBody({ post }: { post: Post }) {
  const meta = [post.job_type, post.cohort, post.degree, post.ownership, post.industry, post.location].filter(Boolean);
  const rows: [string, ReactNode][] = [
    ["招聘岗位", post.position],
    ["网申更新", post.update_date],
    ["网申截止", post.deadline || post.deadline_raw],
    ["网申入口", post.apply_url && <LinkText url={post.apply_url} />],
    ["投递邮箱", post.email],
    ["网申公告", post.announcement_url && <LinkText url={post.announcement_url} />],
    ["原文", !post.company && post.link && <LinkText url={post.link} />],
    ["备注", post.notes],
  ];
  return (
    <div className="mx-auto max-w-[720px]">
      <div className="flex items-center gap-4">
        <span className="grid size-12 flex-none place-items-center rounded-xl bg-fill text-lg font-semibold text-t2">
          {name(post).slice(0, 1)}
        </span>
        <div className="min-w-0">
          <h1 className="m-0 text-lg leading-6 font-semibold">{name(post)}</h1>
          <div className="mt-1 text-t2">{meta.join(" · ")}</div>
        </div>
      </div>
      <p className="mt-6 mb-0">
        <span className={post.relevance === "yes" ? "" : "text-t2"}>{relevance[post.relevance] ?? post.relevance}</span>
        {post.reason && <span className="text-t2">：{post.reason}</span>}
      </p>
      <dl className="mt-6 grid grid-cols-[88px_minmax(0,1fr)] gap-x-4 gap-y-2">
        {rows
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-t2">{k}</dt>
              <dd className="m-0 break-words whitespace-pre-wrap">{v}</dd>
            </div>
          ))}
      </dl>
      <Handle post={post} />
    </div>
  );
}

function LinkText({ url }: { url: string }) {
  if (!/^https?:\/\//.test(url)) return <>{url}</>;
  return (
    <button
      type="button"
      onClick={() => void openURL(url)}
      className="max-w-full truncate text-left underline decoration-edge underline-offset-4 hover:decoration-t1"
      title={url}
    >
      {url.replace(/^https?:\/\//, "")}
    </button>
  );
}

// 处理：三件事可以只做其中几件；做不了的（没有招聘网站、没有截止日期、没有公告）不给勾
function Handle({ post }: { post: Post }) {
  const client = useQueryClient();
  const can: Record<keyof Actions, boolean> = {
    site: careersURL(post.apply_url),
    agenda: !!post.deadline,
    rules: !!post.announcement_url,
  };
  const [picked, setPicked] = useState<Actions>({ site: can.site, agenda: can.agenda, rules: can.rules });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!can.site && !can.agenda && !can.rules) return null;
  const options: [keyof Actions, string][] = [
    ["site", "网申入口加进校招官网清单，每天采集岗位"],
    ["agenda", `截止日期加进日程，提前一天提醒`],
    ["rules", "从网申公告提取校招规则（志愿数等），结果进「待处理」"],
  ];
  return (
    <section className="mt-10">
      <h4 className="m-0 mb-2 text-sm font-semibold">
        处理{post.state === "handled" && <span className="ml-2 font-normal text-t2">已处理过</span>}
      </h4>
      <div className="flex flex-col gap-1">
        {options
          .filter(([k]) => can[k])
          .map(([k, label]) => (
            <label key={k} className="flex h-8 items-center gap-3">
              <input
                type="checkbox"
                checked={!!picked[k]}
                onChange={(e) => setPicked((p) => ({ ...p, [k]: e.target.checked }))}
                className="size-4 accent-t1"
              />
              {label}
            </label>
          ))}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Button
          variant="primary"
          disabled={busy || !(picked.site || picked.agenda || picked.rules)}
          onClick={async () => {
            setBusy(true);
            setError(undefined);
            try {
              await Feeds.handle(post.id, picked);
              await client.invalidateQueries({ queryKey: ["feed-post", post.id] });
              await client.invalidateQueries({ queryKey: ["feed-posts"] });
            } catch (e) {
              setError(message(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          处理
        </Button>
        {error && <span className="text-seal">{error}</span>}
      </div>
    </section>
  );
}

function PostActions({ id }: { id: number }) {
  const post = usePost(id).data;
  const client = useQueryClient();
  const [error, setError] = useState<string>();
  if (!post) return null;
  return (
    <span className="no-drag flex items-center gap-2">
      {error && <span className="text-seal">{error}</span>}
      <span className="text-t2">{stateLabel[post.state] ?? ""}</span>
      {post.state !== "dismissed" && (
        <Button
          variant="text"
          onClick={async () => {
            setError(undefined);
            try {
              await Feeds.dismiss(post.id);
              await client.invalidateQueries({ queryKey: ["feed-posts"] });
              await client.invalidateQueries({ queryKey: ["feed-post", post.id] });
            } catch (e) {
              setError(message(e));
            }
          }}
        >
          不考虑
        </Button>
      )}
    </span>
  );
}
