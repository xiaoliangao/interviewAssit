// 模拟面试 · 实时语音（INT-20～26，原型 r12/interview-voice）。你开口答，面试官出声追问；
// 按空格是「答完了」，面试官说话时你开口会立刻停播（V 发 voice:stop）。
// 连接断了或你点「改用文字」，V 发 voice:error（fallback），这里把页面上的转写和没提交的回答交给文字模式接着问。
// 快慢脑（11-30 改，ADJ-11）：你答完，快嘴先说一句过渡语，慢脑在幕后写下一问的提纲；这段时间显示「面试官在整理下一问」（voice:examine）。
import { Mic } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ConfirmButton } from "@/components/confirm-button";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { events, Interviews, Voice } from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { Ended, Key, MockFrame, type TextHandoff, Thread, type TurnView, useFollowUps } from "./MockText";
import type { Capture, Playback } from "./voice-audio";

type Item = { id: string; who: string; text: string; final: boolean };

// 转写块按到达顺序拼成一问一答：面试官的句子在你开口之后出现就是新的一问
function toTurns(items: Item[]): TurnView[] {
  const turns: TurnView[] = [];
  for (const item of items) {
    const last = turns.at(-1);
    if (item.who === "assistant") {
      if (!last || last.a) turns.push({ key: `v${item.id}`, q: item.text, a: "" });
      else last.q += item.text;
    } else if (last) {
      last.a += item.text;
      last.draft = !item.final;
    } else {
      turns.push({ key: `v${item.id}`, q: "", a: item.text, draft: !item.final });
    }
  }
  return turns;
}

export function MockVoice({
  id,
  sessionId,
  title,
  capture,
  playback,
  onFallback,
}: {
  id: number;
  sessionId: string;
  title: string;
  capture: Capture;
  playback: Playback;
  onFallback: (handoff: TextHandoff) => void;
}) {
  const navigate = useNavigate();
  const [items, setItems] = useState<Item[]>([]);
  const [ready, setReady] = useState(false);
  const [startedAt, setStartedAt] = useState<number>();
  const [error, setError] = useState<string>();
  const [ended, setEnded] = useState<string>();
  const [examining, setExamining] = useState(false);
  const { mark, follows } = useFollowUps(id);
  const live = useRef(true); // 会话还在：离开页面时要停掉
  const readyRef = useRef(false);
  const itemsRef = useRef<Item[]>([]);
  itemsRef.current = items;

  const close = async () => {
    live.current = false;
    readyRef.current = false;
    await Promise.all([capture.close(), playback.close()]);
  };

  useEffect(() => {
    const mine = (e: { sessionId: string; interviewId: number }) => e.sessionId === sessionId || (!e.sessionId && e.interviewId === id);
    void capture
      .start((pcm) => {
        if (readyRef.current) Voice.pushAudio(sessionId, pcm).catch(() => {});
      })
      .catch((e) => setError(message(e)));

    const offs = [
      events.voiceReady.on((e) => {
        if (!mine(e)) return;
        readyRef.current = true;
        setReady(true);
        setStartedAt((s) => s ?? Date.now());
      }),
      events.voiceTranscript.on((e) => {
        if (!mine(e)) return;
        const list = itemsRef.current;
        const i = list.findIndex((x) => x.id === e.itemId);
        // 你开口了：上一问已经说完，记下它问的是哪段经历
        if (i < 0 && e.who === "user" && list.at(-1)?.who === "assistant") {
          const turns = toTurns(list);
          const key = turns.at(-1)?.key;
          if (key) void mark(key);
        }
        setItems((xs) => {
          const j = xs.findIndex((x) => x.id === e.itemId);
          const next = { id: e.itemId, who: e.who, text: e.text, final: e.final };
          return j < 0 ? [...xs, next] : xs.map((x, k) => (k === j ? next : x));
        });
      }),
      events.voiceExamine.on((e) => {
        if (mine(e)) setExamining(e.state === "running");
      }),
      events.voiceAudio.on((e) => {
        if (mine(e) && live.current) playback.push(e);
      }),
      events.voiceStop.on((e) => {
        if (mine(e)) playback.stop(e.utteranceId);
      }),
      events.voiceError.on((e) => {
        if (!mine(e)) return;
        if (e.fallback) {
          void close();
          onFallback({
            turns: toTurns(itemsRef.current).map((t) => ({ ...t, draft: false })),
            pending: e.pendingAnswer?.text || e.transcript || "",
            voiceCost: e.voiceCostMicroCny,
            notice: e.code === "manual" ? undefined : "语音连接已中断，改用文字继续",
            startedAt: Date.now(),
          });
          return;
        }
        if (e.code === "end") {
          // 结束时没存上：同一场再收一次尾
          void close();
          Interviews.end(id, "stopped")
            .then(() => setEnded("stopped"))
            .catch((err) => setError(message(err)));
          return;
        }
        setError(e.message);
      }),
      events.voiceEnded.on((e) => {
        if (!mine(e)) return;
        void close();
        if (e.reason === "stopped") navigate(`/interviews/review/${id}`);
        else setEnded(e.reason);
      }),
    ];
    return () => {
      for (const off of offs) off();
      if (live.current) {
        void Voice.stop(sessionId).catch(() => {});
        void close();
      }
    };
    // 一场会话只挂一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // 空格：答完了
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || !readyRef.current) return;
      if ((e.target as HTMLElement).closest("textarea, input, button")) return;
      e.preventDefault();
      Voice.answerDone(sessionId).catch((err) => setError(message(err)));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sessionId]);

  const turns = toTurns(items);
  return (
    <MockFrame id={id} title={title} startedAt={startedAt}>
      <Thread turns={turns} follows={follows} />
      {ended ? (
        <Ended id={id} reason={ended} />
      ) : (
        <div className="flex flex-none flex-col px-24 pt-6 pb-10">
          <div className="flex items-center gap-4">
            <Button variant="text" disabled={!ready} onClick={() => Voice.useText(sessionId).catch((e) => setError(message(e)))}>
              改用文字
            </Button>
            <span
              role="img"
              aria-label={ready ? "正在听" : "正在连接"}
              className={cn(
                "grid size-14 flex-none place-items-center rounded-full bg-t1 text-on-ink transition-opacity duration-120 ease-ui",
                !ready && "opacity-35",
              )}
            >
              <Mic className="size-6 stroke-[1.5]" />
            </span>
            <span className="text-t2">
              <Key keys="空格" label="答完了" />
            </span>
            <ConfirmButton
              label="结束"
              armedLabel="确认结束"
              variant="text"
              onConfirm={() => Voice.stop(sessionId).catch((e) => setError(message(e)))}
            />
          </div>
          <p className="mt-2 mb-0 h-5 text-t2" aria-live="polite">
            {examining && "面试官在整理下一问"}
          </p>
          {error && <p className="mt-2 mb-0 text-seal">{error}</p>}
        </div>
      )}
    </MockFrame>
  );
}
