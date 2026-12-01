// 模拟面试 · 文字追问（INT-04、05，原型 r11/interview-text）。面试官的句子边出边显示；右栏是这场问到了哪些经历。
// 语音断了退到这里时（INT-26）沿用同一场，页面已有的转写保留，没提交的那段回答放进输入框。
// 这个文件里的外框、对话、右栏也给实时语音（MockVoice.tsx）用。
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowUp, Check, Circle, CircleDot } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ConfirmButton } from "@/components/confirm-button";
import { Toolbar } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { type CoverageItem, events, Interviews, type SpokenLine } from "@/mygo";
import { message } from "@/pages/profile/catalog";

// 一问一答：q 是面试官这一轮说的话，a 是你对它的回答；draft 表示还在说（语音）
export type TurnView = { key: string; q: string; a: string; draft?: boolean };

// 退到文字时从语音页面带过来的东西
export type TextHandoff = {
  turns: TurnView[];
  pending: string;
  voiceCost: number;
  notice?: string;
  startedAt: number;
};

export function endNotice(reason: string) {
  if (reason === "time_limit") return "已到时长上限，本场已结束";
  if (reason === "cost_limit") return "已到花费上限，本场已结束";
  if (reason === "finished") return "面试官已结束本场";
  return "本场已结束";
}

// 本机转写（I 的 Transcript）还原成一问一答：候选人那几句的 turn 是提交时的下一轮，归到它前面那一问
export function turnsFromTranscript(lines: SpokenLine[]): TurnView[] {
  const turns: TurnView[] = [];
  for (const line of lines) {
    if (line.speaker === "interviewer") {
      const key = `t${line.turn}`;
      const last = turns.at(-1);
      if (last?.key === key) last.q += line.text;
      else turns.push({ key, q: line.text, a: "" });
    } else {
      const last = turns.at(-1);
      if (last) last.a += line.text;
      else turns.push({ key: `a${line.turn}`, q: "", a: line.text });
    }
  }
  return turns;
}

function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function useElapsed(startedAt: number | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);
  return startedAt ? clock(now - startedAt) : "00:00";
}

export function useCoverage(id: number) {
  return useQuery({
    queryKey: ["interviews", "coverage", id],
    queryFn: () => Interviews.coverage(id),
    enabled: id > 0,
    meta: { tables: ["interviews"] },
  });
}

// 哪几轮是追问：一轮问完以后记下当时正在问的经历，和上一轮是同一段经历就是追问（缩进一级）
export function useFollowUps(id: number) {
  const [asked, setAsked] = useState<Record<string, number>>({});
  const mark = useCallback(
    async (key: string) => {
      try {
        const items = await Interviews.coverage(id);
        const now = items.find((c) => c.state === "asking");
        if (now) setAsked((m) => (key in m ? m : { ...m, [key]: now.experience_id }));
      } catch {
        /* 右栏自己会重取，这里只影响缩进 */
      }
    },
    [id],
  );
  const follows = (turns: TurnView[], i: number) => {
    const a = asked[turns[i]?.key ?? ""];
    const b = asked[turns[i - 1]?.key ?? ""];
    return a !== undefined && a === b;
  };
  return { mark, follows };
}

export function MockFrame({
  id,
  title,
  startedAt,
  children,
}: {
  id: number;
  title: string;
  startedAt?: number;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const elapsed = useElapsed(startedAt);
  const coverage = useCoverage(id);
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_288px] bg-bg">
      <main className="flex min-h-0 min-w-0 flex-col">
        <Toolbar className="gap-3 px-5">
          <Button variant="icon" className="no-drag" aria-label="返回" onClick={() => navigate("/interviews")}>
            <ArrowLeft />
          </Button>
          <span className="min-w-0 truncate text-t2">{title}</span>
          <span className="ml-auto font-mono tabular-nums">{elapsed}</span>
        </Toolbar>
        {children}
      </main>
      <Coverage items={coverage.data ?? []} />
    </div>
  );
}

function Coverage({ items }: { items: CoverageItem[] }) {
  return (
    <aside aria-label="经历覆盖" className="flex min-h-0 flex-col gap-1 overflow-y-auto bg-bg-list px-4 pt-18 pb-6">
      {items.map((c) => {
        const Icon = c.state === "asking" ? CircleDot : c.state === "asked" ? Check : Circle;
        return (
          <div
            key={c.experience_id}
            className={cn(
              "grid h-10 flex-none grid-cols-[24px_1fr_auto] items-center gap-2 rounded-lg px-2 text-t2",
              c.state === "asking" && "bg-sel font-medium text-t1",
              c.state === "asked" && "text-t1",
            )}
          >
            <Icon className="size-4 stroke-[1.5] text-t2" />
            <span className="truncate">{c.experience}</span>
            {c.questions > 0 && <span className="font-mono tabular-nums">{c.questions}</span>}
          </div>
        );
      })}
    </aside>
  );
}

export function Thread({
  turns,
  follows,
  notice,
}: {
  turns: TurnView[];
  follows: (turns: TurnView[], i: number) => boolean;
  notice?: string;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [turns, notice]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-24 pt-8">
      <div className="flex flex-col gap-6">
        {turns.map((t, i) => {
          const now = i === turns.length - 1;
          return (
            <div
              key={t.key}
              className={cn(
                "flex max-w-160 flex-col gap-2",
                follows(turns, i) && "ml-6 pl-5 shadow-[inset_2px_0_0_var(--edge)]",
                now && "mt-2",
              )}
            >
              {t.q && <div className={now ? "text-lg leading-7 font-semibold" : "font-medium"}>{t.q}</div>}
              {(t.a || t.draft) && (
                <div className={now ? "text-t1" : "text-t2"}>
                  {t.a}
                  {t.draft && <Caret />}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {notice && <p className="mt-6 mb-0 text-t2">{notice}</p>}
      <div ref={end} className="h-px" />
    </div>
  );
}

export function Caret() {
  return <span aria-hidden className="ml-0.5 inline-block h-4 w-0.5 bg-t1 align-[-3px] motion-safe:animate-pulse" />;
}

export function Key({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <kbd className="rounded bg-raised px-1.5 font-mono text-[11px] leading-4 font-medium text-t1 shadow-[inset_0_0_0_0.5px_var(--edge)]">
        {keys}
      </kbd>
      {label}
    </span>
  );
}

// 结束以后：原因一行，去复盘
export function Ended({ id, reason }: { id: number; reason: string }) {
  const navigate = useNavigate();
  return (
    <div className="flex flex-none items-center gap-4 px-24 pt-6 pb-10">
      <span className="text-t2">{endNotice(reason)}</span>
      <Button variant="primary" className="ml-auto" onClick={() => navigate(`/interviews/review/${id}`)}>
        查看复盘
      </Button>
    </div>
  );
}

export function MockText({ id, title, handoff }: { id: number; title: string; handoff?: TextHandoff }) {
  const navigate = useNavigate();
  const [turns, setTurns] = useState<TurnView[]>(() => handoff?.turns ?? []);
  const [text, setText] = useState(handoff?.pending ?? "");
  const [startedAt, setStartedAt] = useState<number | undefined>(handoff?.startedAt);
  const [busy, setBusy] = useState(true);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();
  const [ended, setEnded] = useState<string>();
  const { mark, follows } = useFollowUps(id);
  const voiceCost = handoff?.voiceCost ?? 0;
  const opened = useRef(false);

  // 面试官这一轮的句子：同一轮接在一起，新一轮另起一问
  useEffect(
    () =>
      events.interviewSentence.on((s) => {
        if (s.interview_id !== id) return;
        const key = `t${s.turn}`;
        setTurns((ts) => {
          const i = ts.findIndex((t) => t.key === key);
          if (i < 0) return [...ts, { key, q: s.text, a: "" }];
          return ts.map((t, j) => (j === i ? { ...t, q: t.q + s.text } : t));
        });
      }),
    [id],
  );

  const run = useCallback(
    async (answer: string) => {
      setBusy(true);
      setError(undefined);
      try {
        const r = await Interviews.turn(id, {
          text: answer,
          voice_cost_micro_cny: voiceCost > 0 ? voiceCost : undefined,
        });
        await mark(`t${r.turn}`);
        if (r.done) {
          await Interviews.end(id, r.reason || "finished");
          setEnded(r.reason || "finished");
        }
        return true;
      } catch (e) {
        setError(message(e));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [id, mark, voiceCost],
  );

  // 进页面：语音退过来的先把这场切成文字；新开的一场先读本机转写，还没有内容就交空回答开场
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void (async () => {
      try {
        if (handoff) {
          for (let i = 0; ; i++) {
            try {
              await Interviews.switchToText(id);
              break;
            } catch (e) {
              if (i >= 5) throw e;
              await new Promise((r) => setTimeout(r, 500));
            }
          }
          setReady(true);
          // 语音还没开口就转过来（没有麦克风、你选了文字）：交空回答开场
          if (handoff.turns.length === 0) await run("");
          else setBusy(false);
          return;
        }
        const transcript = await Interviews.transcript(id).catch(() => undefined);
        const lines = transcript?.lines ?? [];
        setStartedAt(lines[0]?.start_ms || Date.now());
        if (lines.length > 0) {
          setTurns(turnsFromTranscript(lines));
          setBusy(false);
          setReady(true);
          return;
        }
        setReady(true);
        await run("");
      } catch (e) {
        setError(message(e));
        setBusy(false);
      }
    })();
  }, [handoff, id, run]);

  const submit = async () => {
    const answer = text.trim();
    if (!answer || busy) return;
    const before = turns;
    setTurns((ts) => ts.map((t, i) => (i === ts.length - 1 ? { ...t, a: answer } : t)));
    setText("");
    if (!(await run(answer))) {
      setTurns(before);
      setText(answer);
    }
  };

  return (
    <MockFrame id={id} title={title} startedAt={startedAt}>
      <Thread turns={turns} follows={follows} notice={handoff?.notice} />
      {ended ? (
        <Ended id={id} reason={ended} />
      ) : (
        <div className="flex flex-none items-end gap-4 px-24 pt-6 pb-10">
          <div className="min-w-0 flex-1">
            <div className="rounded-2xl bg-fill px-4 pt-4 pb-3">
              <textarea
                aria-label="回答"
                value={text}
                disabled={!ready}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void submit();
                  }
                }}
                className="max-h-60 min-h-12 w-full resize-none bg-transparent leading-6 text-t1 outline-none [field-sizing:content]"
              />
              <div className="mt-3 flex items-center justify-between">
                <span className="flex gap-4 text-xs leading-4 text-t2">
                  <Key keys="回车" label="提交回答" />
                  <Key keys="⇧ 回车" label="换行" />
                </span>
                <button
                  type="button"
                  aria-label="提交"
                  disabled={busy || !text.trim()}
                  onClick={() => void submit()}
                  className="grid size-8 flex-none place-items-center rounded-full bg-t1 text-on-ink outline-none transition-opacity duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1 disabled:opacity-35"
                >
                  <ArrowUp className="size-[18px] stroke-2" />
                </button>
              </div>
            </div>
            {error && <p className="mt-2 mb-0 text-seal">{error}</p>}
          </div>
          <ConfirmButton
            label="结束"
            armedLabel="确认结束"
            variant="text"
            disabled={busy || !ready}
            onConfirm={async () => {
              try {
                await Interviews.end(id, "user");
                navigate(`/interviews/review/${id}`);
              } catch (e) {
                setError(message(e));
              }
            }}
          />
        </div>
      )}
    </MockFrame>
  );
}
