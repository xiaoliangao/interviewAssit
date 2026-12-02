// 能力（第 14 步，ABL-07、08、10，原型 r6/ability）：按求职方向列能力项，分「待提升」「优势项」「缺少证据」三组；
// 详情是五档标准（当前档带依据、下一档带缺项）、提升建议和变化记录。能力清单和标准先起草、你确认后才评档。
// 数据来自 Ability（cmd/app/ability.go），设计见「能力与方向推荐（12-01 定）· 能力评级」。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Gauge } from "lucide-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams } from "react-router";
import { useShell } from "@/app/shell-state";
import { ConfirmButton } from "@/components/confirm-button";
import {
  Empty,
  GroupLabel,
  ListDetail,
  Row,
  SearchBox,
  Title,
} from "@/components/layout";
import { Segmented } from "@/components/segmented";
import { Sheet } from "@/components/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  type AbilityItem,
  Ability as api,
  type DetailResult,
  type DraftItem,
  type ReferenceView,
  type Suggestion,
} from "@/mygo";
import { mdhm } from "@/pages/offers/format";
import { message } from "@/pages/profile/catalog";
import { useTargets } from "@/pages/profile/Target";

const GRADES = ["A", "B", "C", "D", "E"] as const;
// 这些表变了能力页就刷新：清单和草稿、评级、证据（经历要点、出处、面试）、方向
const tables = [
  "target_skills",
  "ability_drafts",
  "skill_grades",
  "claims",
  "claim_sources",
  "interviews",
  "targets",
  "settings",
  "tasks",
];

const groupLabel: Record<string, string> = {
  improve: "待提升",
  strength: "优势项",
  missing: "缺少证据",
};
const stateLabel: Record<string, string> = {
  awaiting_rubric: "标准待确认",
  pending: "待评估",
  unavailable: "模型暂不可用",
  missing: "尚无能力证据",
};
const triggerLabel: Record<string, string> = {
  assessment: "按证据评估",
  no_evidence: "没有证据",
  no_safe_evidence: "没有可用的证据",
  manual_correction: "手动纠正",
};
// 证据种类见 internal/memory/ability/evidence.go；后端只在依据失效时给 label
const refLabel: Record<string, string> = {
  claim: "经历要点",
  project: "项目出处",
  verified_code: "已核对源码",
  mock_answer: "模拟面试回答",
  mock_correct: "模拟面试正确回答",
  mock_gap: "模拟面试未答出",
  real_recap: "真实面试回答",
  real_gap: "真实面试未答出",
};

// 能点开的去处：模拟面试看复盘，经历要点和项目出处看经历；真实面试没有按面试编号的页面，只显示种类
function refPath(r: ReferenceView) {
  if (r.kind.startsWith("mock_")) return `/interviews/review/${r.id}`;
  if (r.kind === "claim") return `/profile/experience/${r.id}`;
  if ((r.kind === "project" || r.kind === "verified_code") && r.claim_id)
    return `/profile/experience/${r.claim_id}`;
  return undefined;
}

// 下一档：C 的下一档是 B；A 没有下一档；还没有档位时不标
function nextGrade(grade: string | null) {
  if (!grade) return undefined;
  const i = GRADES.indexOf(grade as (typeof GRADES)[number]);
  return i > 0 ? GRADES[i - 1] : undefined;
}

export function Ability() {
  const params = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  // 方向跟着侧栏的全局方向切换走（当前方向）
  const { current: target } = useTargets();
  const [query, setQuery] = useState("");
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [baseline, setBaseline] = useState(false);

  const list = useQuery({
    queryKey: ["ability", target],
    queryFn: () => api.list({ target_id: target }),
    meta: { tables },
  });
  const draft = useQuery({
    queryKey: ["ability", target, "draft"],
    queryFn: () => api.getDraft({ target_id: target }),
    enabled: target > 0,
    meta: { tables },
  });
  const disabled = useQuery({
    queryKey: ["ability", target, "disabled"],
    queryFn: () => api.disabled({ target_id: target }),
    enabled: target > 0,
    meta: { tables },
  });

  const data = list.data;
  const q = query.trim().toLowerCase();
  const match = (it: AbilityItem) =>
    !q ||
    it.name.toLowerCase().includes(q) ||
    it.aliases.some((a) => a.toLowerCase().includes(q));
  const groups = (data?.groups ?? []).map((g) => ({
    ...g,
    items: g.items.filter(match),
  }));
  const items = groups.flatMap((g) => g.items);
  const draftItems = draft.data?.items ?? [];
  const hasDraft = draft.data?.state === "pending" || draftItems.length > 0;
  const sel = params.id;
  const selected =
    sel === "draft"
      ? undefined
      : (items.find((it) => it.skill_id === Number(sel)) ??
        (sel ? undefined : items[0]));

  const restore = async (skillID: number) => {
    await api.setEnabled({
      target_id: target,
      skill_id: skillID,
      revision: data?.revision ?? 0,
      enabled: true,
    });
    await client.invalidateQueries({ queryKey: ["ability", target] });
  };

  let listBody: ReactNode;
  if (list.error) {
    listBody = <Empty>读不到能力：{message(list.error)}</Empty>;
  } else if (data?.state === "no_target") {
    listBody = (
      <Empty>
        <div className="flex flex-col items-center gap-4">
          <span>尚未设置求职方向</span>
          <Button
            variant="primary"
            onClick={() => navigate("/profile/target/new")}
          >
            新建方向
          </Button>
        </div>
      </Empty>
    );
  } else if (data && data.state === "empty" && !hasDraft) {
    listBody = <NoSkills target={target} />;
  } else {
    listBody = (
      <>
        {hasDraft && (
          <div className="pt-2">
            <Row
              selected={sel === "draft"}
              onClick={() => navigate("/ability/draft")}
              title="能力清单草稿"
              sub={
                draft.data?.state === "pending"
                  ? "正在起草"
                  : `${draftItems.length} 项待确认`
              }
              owed={draft.data?.state !== "pending"}
            />
          </div>
        )}
        {groups.map((g) =>
          g.items.length === 0 ? null : (
            <section key={g.key}>
              <GroupLabel count={g.items.length}>
                {groupLabel[g.key] ?? g.key}
              </GroupLabel>
              <div className="flex flex-col gap-1">
                {g.items.map((it) => (
                  <Row
                    key={it.skill_id}
                    selected={it.skill_id === selected?.skill_id}
                    onClick={() => navigate(`/ability/${it.skill_id}`)}
                    title={it.name}
                    sub={`面经提及 ${it.mentions} 次`}
                    meta={
                      <span className="text-sm font-semibold text-t1">
                        {it.grade ?? "—"}
                      </span>
                    }
                  />
                ))}
              </div>
            </section>
          ),
        )}
        {(disabled.data ?? []).length > 0 && (
          <section>
            <GroupLabel count={disabled.data?.length}>已停用</GroupLabel>
            <div className="flex flex-col gap-1">
              {disabled.data?.map((d) => (
                <div
                  key={d.skill_id}
                  className="flex items-center justify-between rounded-lg px-3 py-2 text-t2"
                >
                  <span className="truncate">{d.name}</span>
                  <Button
                    variant="text"
                    size="sm"
                    onClick={() => void restore(d.skill_id)}
                  >
                    恢复
                  </Button>
                </div>
              ))}
            </div>
          </section>
        )}
      </>
    );
  }

  return (
    <>
      <ListDetail
        hasSelection={!!sel}
        onBack={() => navigate("/ability")}
        listToolbar={
          <>
            <SearchBox value={query} onChange={setQuery} />
          </>
        }
        detailToolbar={
          <div ref={setActions} className="no-drag flex items-center gap-2" />
        }
        list={listBody}
        detail={
          sel === "draft" && target > 0 ? (
            <DraftEditor key={target} target={target} actions={actions} />
          ) : selected ? (
            <SkillDetail
              key={`${target}:${selected.skill_id}`}
              target={target}
              item={selected}
              revision={data?.revision ?? 0}
              actions={actions}
              onBaseline={() => setBaseline(true)}
            />
          ) : (
            <Empty>
              <Gauge className="size-6 stroke-[1.5] text-t2" />
            </Empty>
          )
        }
      />
      <Baseline target={target} open={baseline} onOpenChange={setBaseline} />
    </>
  );
}

// 已有方向、还没有能力项：起草清单（规则先出，有模型再补），或者手动加一项
function NoSkills({ target }: { target: number }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const start = async (manual: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      if (manual) {
        const view = await api.getDraft({ target_id: target });
        await api.saveDraft({
          target_id: target,
          revision: view.revision,
          items: [...view.items, blankItem()],
        });
      } else {
        await api.draft({ target_id: target });
      }
      await client.invalidateQueries({ queryKey: ["ability", target] });
      navigate("/ability/draft");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Empty>
      <div className="flex flex-col items-center gap-4">
        <span>尚未添加能力项</span>
        <div className="flex gap-2">
          <Button variant="text" disabled={busy} onClick={() => start(true)}>
            手动添加
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => start(false)}
          >
            起草能力清单
          </Button>
        </div>
        {error && <span className="text-t1">{error}</span>}
      </div>
    </Empty>
  );
}

function blankItem(): DraftItem {
  return {
    key: "",
    name: "",
    aliases: [],
    refs: [],
    criteria: {},
    practice_question_ids: [],
    project_task: "",
    doc_key: "",
  };
}

function SkillDetail({
  target,
  item,
  revision,
  actions,
  onBaseline,
}: {
  target: number;
  item: AbilityItem;
  revision: number;
  actions: HTMLElement | null;
  onBaseline: () => void;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const shell = useShell();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [correcting, setCorrecting] = useState(false);
  const detail = useQuery({
    queryKey: ["ability", target, "detail", item.skill_id],
    queryFn: () => api.detail({ target_id: target, skill_id: item.skill_id }),
    meta: { tables },
  });
  const d = detail.data;
  const it = d?.item ?? item;
  const next = nextGrade(it.grade);
  const practice = d?.suggestions.find(
    (s) => s.action === "practice" && (s.questions?.length ?? 0) > 0,
  );

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["ability", target] });
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const startPractice = (s: Suggestion) =>
    act(async () => {
      const r = await api.practice({
        target_id: target,
        skill_id: it.skill_id,
        suggestion_id: s.id,
      });
      navigate(`/interviews/mock/${r.interview_id}`);
    });

  // 每屏只有一个主要操作，随状态换：标准待确认 → 确认标准；没证据 → 做一场摸底面试；有练习题 → 练习这 N 题
  let primary: ReactNode = null;
  if (it.assessment_state === "awaiting_rubric")
    primary = (
      <Button variant="primary" onClick={() => navigate("/ability/draft")}>
        确认标准
      </Button>
    );
  else if (it.assessment_state === "missing")
    primary = (
      <Button variant="primary" onClick={onBaseline}>
        做一场摸底面试
      </Button>
    );
  else if (practice)
    primary = (
      <Button
        variant="primary"
        disabled={busy}
        onClick={() => void startPractice(practice)}
      >
        练习这 {practice.questions?.length} 题
      </Button>
    );

  const meta = [
    it.grade ?? "—",
    it.applied_jobs > 0 ? `正式投递中 ${it.applied_jobs} 个岗位要求` : "",
    `面经提及 ${it.mentions} 次`,
    it.assessment_state !== "graded" && it.assessment_state !== "missing"
      ? stateLabel[it.assessment_state]
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="mx-auto max-w-[720px]">
      {actions &&
        createPortal(
          <>
            <ConfirmButton
              label="停用"
              armedLabel="确认停用"
              variant="text"
              disabled={busy}
              onConfirm={() =>
                act(async () => {
                  await api.setEnabled({
                    target_id: target,
                    skill_id: it.skill_id,
                    revision,
                    enabled: false,
                  });
                  navigate("/ability");
                })
              }
            />
            {d && d.eval_epoch > 0 && (it.grade || correctionRefs(d).length > 0) && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setCorrecting(true)}
              >
                纠正档位
              </Button>
            )}
            {primary}
          </>,
          actions,
        )}
      <Title meta={meta}>{it.name}</Title>
      {detail.error && (
        <p className="mt-6 mb-0">读不到详情：{message(detail.error)}</p>
      )}
      {d && (
        <>
          <Criteria detail={d} next={next} />
          {d.suggestions.length > 0 && (
            <Block title="提升建议">
              <ol className="m-0 flex list-none flex-col gap-4 p-0">
                {d.suggestions.slice(0, 3).map((s, i) => (
                  <li
                    key={s.id}
                    className="grid grid-cols-[20px_1fr_auto] items-start gap-x-3"
                  >
                    <span className="num text-t2">{i + 1}</span>
                    <div className="min-w-0">
                      <div>{suggestionTitle(s)}</div>
                      {s.kind === "practice" &&
                        s.questions?.map((q) => (
                          <div key={q.text} className="mt-0.5 line-clamp-2">
                            {q.text}
                          </div>
                        ))}
                      <div className="mt-0.5 text-t2">
                        对应 {s.grade} 档：{s.criterion}
                      </div>
                    </div>
                    <SuggestionAction
                      suggestion={s}
                      busy={busy}
                      onPractice={() => void startPractice(s)}
                      onAssistant={() =>
                        shell.ask(
                          `把「${it.name}」的练习项目拆成步骤：${trimEnd(s.deliverable ?? s.title)}${s.verification ? `。验证方式：${trimEnd(s.verification)}` : ""}。`,
                        )
                      }
                      onDocument={() =>
                        act(() =>
                          api.openDocument({
                            target_id: target,
                            skill_id: it.skill_id,
                            doc_key: s.doc_key ?? "",
                          }),
                        )
                      }
                    />
                  </li>
                ))}
              </ol>
            </Block>
          )}
          {d.history.length > 0 && (
            <Block title="变化记录">
              <div className="flex flex-col gap-1">
                {d.history.map((h) => (
                  <HistoryRow key={h.id} entry={h} />
                ))}
              </div>
            </Block>
          )}
        </>
      )}
      {error && <p className="mt-6 mb-0">{error}</p>}
      {d && (
        <CorrectGrade
          open={correcting}
          onOpenChange={setCorrecting}
          target={target}
          detail={d}
        />
      )}
    </div>
  );
}

// 后端的产物和验证文字自带句末标点，拼句前去掉，免得出现「。。」
const trimEnd = (t: string) => t.replace(/[。．.；;，,\s]+$/u, "");

function suggestionTitle(s: Suggestion) {
  if (s.kind === "practice" && s.questions?.length)
    return `练习 ${s.questions.length} 道题`;
  if (s.kind === "project" && s.deliverable)
    return `编写练习项目：${s.deliverable}`;
  // 目录里有的标题自带「文档」（「Go 文档」「MDN Web 文档」），有的没有（「Apache Kafka」）
  if (s.kind === "document" && s.doc_key && s.chapter)
    return `阅读 ${s.title}${s.title.endsWith("文档") ? "" : " 文档"}「${s.chapter}」一节`;
  return s.title;
}

function SuggestionAction({
  suggestion: s,
  busy,
  onPractice,
  onAssistant,
  onDocument,
}: {
  suggestion: Suggestion;
  busy: boolean;
  onPractice: () => void;
  onAssistant: () => void;
  onDocument: () => void;
}) {
  if (s.action === "practice")
    return (
      <Button variant="secondary" size="sm" disabled={busy} onClick={onPractice}>
        练习
      </Button>
    );
  if (s.action === "assistant")
    return (
      <Button variant="secondary" size="sm" onClick={onAssistant}>
        交给助手
      </Button>
    );
  if (s.action === "open_document" && s.doc_key)
    return (
      <Button variant="secondary" size="sm" disabled={busy} onClick={onDocument}>
        打开
      </Button>
    );
  return <span />;
}

// 评分标准：五档逐行；当前档列出依据，下一档列出缺项
function Criteria({ detail: d, next }: { detail: DetailResult; next?: string }) {
  const grade = d.item.grade;
  const confirmed = Object.keys(d.criteria ?? {}).length > 0;
  return (
    <Block title="评分标准">
      {!confirmed ? (
        <p className="m-0 text-t2">评分标准尚未确认</p>
      ) : (
        <div className="flex flex-col gap-4">
          {GRADES.map((g) => (
            <div key={g} className="grid grid-cols-[20px_1fr] gap-x-3">
              <span className="font-semibold">{g}</span>
              <div className="min-w-0">
                <div className="flex items-start justify-between gap-3">
                  <span className={g === grade || g === next ? "" : "text-t2"}>
                    {d.criteria[g] ?? "—"}
                  </span>
                  {g === grade && <Tag>当前</Tag>}
                  {g === next && <Tag>下一档</Tag>}
                </div>
                {g === grade && d.current_refs.length > 0 && (
                  <Refs refs={d.current_refs} />
                )}
                {g === next && d.next_gaps.length > 0 && (
                  <Refs refs={d.next_gaps} />
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {d.item.assessment_state === "missing" && (
        <p className="mt-4 mb-0 text-t2">尚无能力证据</p>
      )}
    </Block>
  );
}

function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="flex-none rounded-md bg-fill px-1.5 text-xs leading-5 text-t2">
      {children}
    </span>
  );
}

function Refs({ refs }: { refs: ReferenceView[] }) {
  const navigate = useNavigate();
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {refs.map((r) => {
        const text = r.can_open
          ? (r.label ?? refLabel[r.kind] ?? "依据")
          : "依据已移除";
        const path = r.can_open ? refPath(r) : undefined;
        const open = path ? () => navigate(path) : undefined;
        return open ? (
          <button
            key={`${r.kind}:${r.id}:${r.sub_index}:${r.offset}`}
            type="button"
            onClick={open}
            className="rounded-md bg-fill px-2 text-xs leading-6 text-t1 hover:bg-hover"
          >
            {text}
          </button>
        ) : (
          <span
            key={`${r.kind}:${r.id}:${r.sub_index}:${r.offset}`}
            className="rounded-md bg-fill px-2 text-xs leading-6 text-t2"
          >
            {text}
          </span>
        );
      })}
    </div>
  );
}

function HistoryRow({ entry: h }: { entry: DetailResult["history"][number] }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="-mx-3 grid w-[calc(100%+24px)] grid-cols-[96px_24px_1fr_auto] items-center gap-x-3 rounded-lg px-3 py-2 text-left hover:bg-hover"
      >
        <span className="num text-t2">{mdhm(h.created_at)}</span>
        <span className="font-semibold">{h.grade ?? "—"}</span>
        <span className="truncate">
          {triggerLabel[h.trigger] ?? h.trigger}
        </span>
        <span className="num text-xs text-t2">标准第 {h.rubric_version} 版</span>
      </button>
      {open && (
        <div className="pb-2 pl-[120px]">
          {h.refs.length > 0 ? (
            <Refs refs={h.refs} />
          ) : (
            <span className="text-t2">没有引用</span>
          )}
        </div>
      )}
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="m-0 mb-4 text-xs leading-4 font-semibold text-t2">
        {title}
      </h2>
      {children}
    </section>
  );
}

// 纠正可引用的依据：先用当前档仍有效的引用；当前没有档位（例如已纠正为「无」）时，退回最近一条记录里仍有效的引用，
// 这样纠正错了还能改回来。缺项类引用（*_gap）只能解释不足，后端不收
function correctionRefs(d: DetailResult) {
  const usable = (refs: ReferenceView[]) =>
    refs.filter((r) => r.can_open && !r.kind.endsWith("_gap"));
  const current = usable(d.current_refs);
  if (current.length > 0) return current;
  for (const h of d.history) {
    const refs = usable(h.refs);
    if (refs.length > 0) return refs;
  }
  return [];
}

// 纠正档位：选一档（或「无」），可加入评测集。依据沿用当前档仍有效的引用（后端要求 1～4 条，A、B 须有强证据）；
// 改成「无」时不带依据
function CorrectGrade({
  open,
  onOpenChange,
  target,
  detail: d,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  target: number;
  detail: DetailResult;
}) {
  const client = useQueryClient();
  const [grade, setGrade] = useState<string>(d.item.grade ?? "none");
  const [addToEval, setAddToEval] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api.correctGrade({
        target_id: target,
        skill_id: d.item.skill_id,
        eval_epoch: d.eval_epoch,
        grade: grade === "none" ? null : grade,
        refs:
          grade === "none"
            ? []
            : correctionRefs(d)
                .slice(0, 4)
                .map(({ can_open: _c, label: _l, ...ref }) => ref),
        add_to_eval: addToEval,
      });
      await client.invalidateQueries({ queryKey: ["ability", target] });
      onOpenChange(false);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={`纠正「${d.item.name}」的档位`}
      actions={
        <>
          <Button variant="text" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            保存
          </Button>
        </>
      }
    >
      <div className="mt-6 flex flex-col gap-4">
        <Segmented
          value={grade}
          options={[
            ...GRADES.map((g) => ({ value: g, label: g })),
            { value: "none", label: "无" },
          ]}
          onChange={setGrade}
        />
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={addToEval}
            onChange={(e) => setAddToEval(e.target.checked)}
          />
          加入评测集
        </label>
        {error && <p className="m-0">{error}</p>}
      </div>
    </Sheet>
  );
}

// 摸底面试：先看题目，再开始；20 分钟，文字
function Baseline({
  target,
  open,
  onOpenChange,
}: {
  target: number;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const preview = useQuery({
    queryKey: ["ability", target, "baseline"],
    queryFn: () => api.baseline({ target_id: target, start: false }),
    enabled: open && target > 0,
  });
  const questions = preview.data?.questions ?? [];
  const start = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.baseline({ target_id: target, start: true });
      onOpenChange(false);
      if (r.interview_id) navigate(`/interviews/mock/${r.interview_id}`);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="摸底面试 · 20 分钟"
      actions={
        <>
          <Button variant="text" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={busy || questions.length === 0}
            onClick={() => void start()}
          >
            开始
          </Button>
        </>
      }
    >
      <div className="mt-6">
        {preview.error ? (
          <p className="m-0">{message(preview.error)}</p>
        ) : questions.length === 0 ? (
          <p className="m-0 text-t2">
            {preview.isLoading ? "正在选题" : "暂无可用的题目"}
          </p>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {questions.map((q, i) => (
              <li key={`${i}:${q.text}`} className="grid grid-cols-[20px_1fr] gap-x-3">
                <span className="num text-t2">{i + 1}</span>
                <div>
                  <div>{q.text}</div>
                  <div className="mt-0.5 text-t2">
                    {q.target_name} · {q.skill_name}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
        {error && <p className="mt-4 mb-0">{error}</p>}
      </div>
    </Sheet>
  );
}

// 能力清单草稿：逐项改名称、别名和五档标准，勾选后确认；五档写全才能确认
function DraftEditor({
  target,
  actions,
}: {
  target: number;
  actions: HTMLElement | null;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const draft = useQuery({
    queryKey: ["ability", target, "draft"],
    queryFn: () => api.getDraft({ target_id: target }),
    meta: { tables },
  });
  const [edits, setEdits] = useState<DraftItem[]>();
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const items = edits ?? draft.data?.items ?? [];
  const revision = draft.data?.revision ?? 0;
  const complete = (it: DraftItem) =>
    it.name.trim() !== "" && GRADES.every((g) => (it.criteria[g] ?? "").trim());

  const update = (i: number, next: Partial<DraftItem>) =>
    setEdits(items.map((it, j) => (j === i ? { ...it, ...next } : it)));

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      setEdits(undefined);
      await client.invalidateQueries({ queryKey: ["ability", target] });
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  // 先存下改动，再按存好后的键确认勾选的几项（新加的项由后端按名称定键）
  const confirm = () =>
    run(async () => {
      const names = items
        .filter((_, i) => checked.has(i))
        .map((it) => it.name.trim());
      const saved = await api.saveDraft({
        target_id: target,
        revision,
        items,
      });
      const view = await api.getDraft({ target_id: target });
      const keys = view.items
        .filter((it) => names.includes(it.name.trim()))
        .map((it) => it.key);
      await api.confirmDraft({
        target_id: target,
        revision: saved.revision,
        item_keys: keys,
      });
      setChecked(new Set());
      if (view.items.length === keys.length) navigate("/ability");
    });

  const pending = draft.data?.state === "pending";
  return (
    <div className="mx-auto max-w-[720px]">
      {actions &&
        createPortal(
          <>
            <Button
              variant="text"
              disabled={busy || pending}
              onClick={() => run(() => api.draft({ target_id: target }))}
            >
              重新起草
            </Button>
            <Button
              variant="secondary"
              disabled={busy || edits === undefined}
              onClick={() =>
                run(() => api.saveDraft({ target_id: target, revision, items }))
              }
            >
              保存
            </Button>
            <Button
              variant="primary"
              disabled={
                busy ||
                checked.size === 0 ||
                items.some((it, i) => checked.has(i) && !complete(it))
              }
              onClick={() => void confirm()}
            >
              确认所选
            </Button>
          </>,
          actions,
        )}
      <div className="flex items-end justify-between gap-4">
        <Title meta={pending ? "正在起草" : `${items.length} 项`}>
          能力清单草稿
        </Title>
        {items.length > 0 && (
          <Button
            variant="text"
            size="sm"
            onClick={() =>
              setChecked(
                checked.size === items.length
                  ? new Set()
                  : new Set(items.map((_, i) => i)),
              )
            }
          >
            {checked.size === items.length ? "全不选" : "全选"}
          </Button>
        )}
      </div>
      <div className="mt-8 flex flex-col gap-8">
        {items.map((it, i) => (
          <DraftCard
            key={it.key || `new-${i}`}
            item={it}
            checked={checked.has(i)}
            onCheck={(v) =>
              setChecked((s) => {
                const n = new Set(s);
                if (v) n.add(i);
                else n.delete(i);
                return n;
              })
            }
            onChange={(next) => update(i, next)}
            onRemove={() => {
              setEdits(items.filter((_, j) => j !== i));
              setChecked(new Set());
            }}
          />
        ))}
      </div>
      <Button
        className="mt-6"
        variant="text"
        disabled={busy}
        onClick={() => setEdits([...items, blankItem()])}
      >
        手动添加
      </Button>
      {error && <p className="mt-6 mb-0">{error}</p>}
    </div>
  );
}

function DraftCard({
  item: it,
  checked,
  onCheck,
  onChange,
  onRemove,
}: {
  item: DraftItem;
  checked: boolean;
  onCheck: (v: boolean) => void;
  onChange: (next: Partial<DraftItem>) => void;
  onRemove: () => void;
}) {
  const [aliases, setAliases] = useState(it.aliases.join("、"));
  return (
    <section className="rounded-xl p-4 shadow-[0_0_0_var(--hair)_var(--edge)]">
      <div className="flex items-center gap-3">
        <input
          type="checkbox"
          aria-label="确认这一项"
          checked={checked}
          onChange={(e) => onCheck(e.target.checked)}
        />
        <Input
          className="flex-1 font-medium"
          aria-label="能力名称"
          value={it.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        {it.needs_confirmation && <Tag>归属待确认</Tag>}
        <Button variant="text" size="sm" onClick={onRemove}>
          删除
        </Button>
      </div>
      <div className="mt-3 grid grid-cols-[48px_1fr] items-center gap-x-3 gap-y-2">
        <span className="text-t2">别名</span>
        <Input
          aria-label="别名"
          value={aliases}
          onChange={(e) => {
            setAliases(e.target.value);
            onChange({
              aliases: e.target.value
                .split(/[、,，;；]+/)
                .map((s) => s.trim())
                .filter(Boolean),
            });
          }}
        />
        {GRADES.map((g) => (
          <CriterionInput
            key={g}
            grade={g}
            value={it.criteria[g] ?? ""}
            onChange={(v) => onChange({ criteria: { ...it.criteria, [g]: v } })}
          />
        ))}
      </div>
    </section>
  );
}

function CriterionInput({
  grade,
  value,
  onChange,
}: {
  grade: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <>
      <span className="font-semibold">{grade}</span>
      <Input
        aria-label={`${grade} 档标准`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </>
  );
}
