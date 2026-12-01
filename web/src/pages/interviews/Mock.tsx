// 模拟面试进行中（/interviews/mock/:id）：id 是已准备好的一场，走文字追问。
// /interviews/mock/new?mode=voice&application=ID：先准备、报价（INT-25 开场前显示预计花费，计入月度上限），
// 你点「开始」才问麦克风、开语音；没有麦克风或被拒绝时同一场直接转文字（INT-20）。
// 查询参数 application（可缺省）只用来在顶栏显示「公司 · 岗位」。
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Button } from "@/components/ui/button";
import { Applications, type Estimate, Interviews, Voice } from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { MockFrame, MockText, type TextHandoff } from "./MockText";
import { MockVoice } from "./MockVoice";
import { Capture, type MicState, openMicrophone, Playback } from "./voice-audio";

function yuan(micro: number) {
  return `¥${(micro / 1e6).toFixed(2)}`;
}

function useTitle(application: number) {
  const detail = useQuery({
    queryKey: ["applications", "detail", application],
    queryFn: () => Applications.detail(application),
    enabled: application > 0,
  });
  const d = detail.data;
  return d ? [d.company, d.title].filter(Boolean).join(" · ") : "模拟面试";
}

export function MockPage({ id }: { id: number }) {
  const [params] = useSearchParams();
  const application = Number(params.get("application")) || 0;
  const title = useTitle(application);
  if (Number.isFinite(id) && id > 0) return <MockText key={id} id={id} title={title} />;
  if (params.get("mode") === "voice") return <VoiceStart application={application} title={title} />;
  const question = Number(params.get("question")) || 0;
  return <TextStart application={application} question={question} title={title} />;
}

// 没带编号的文字模拟：按这次投递（或主简历）准备一场再开始；带 question 时是面经题目页的「练习此题」
function TextStart({ application, question, title }: { application: number; question: number; title: string }) {
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (question
      ? Interviews.practiceQuestion(application, question, { mode: "text" })
      : Interviews.prepare({ mode: "text", application_id: application || undefined })
    )
      .then((id) => navigate(`/interviews/mock/${id}${application ? `?application=${application}` : ""}`, { replace: true }))
      .catch((e) => setError(message(e)));
  }, [application, question, navigate]);
  return (
    <MockFrame id={0} title={title}>
      <div className="flex-1 px-24 pt-8 text-t2">{error ? <span className="text-seal">{error}</span> : "正在准备问题"}</div>
    </MockFrame>
  );
}

type Phase =
  | { kind: "preparing" }
  | { kind: "quote"; estimate: Estimate }
  | { kind: "voice"; id: number; sessionId: string; capture: Capture; playback: Playback }
  | { kind: "text"; id: number; handoff: TextHandoff }
  | { kind: "error"; message: string };

const micNotice: Record<MicState, string> = {
  ready: "",
  denied: "未取得麦克风权限，改用文字进行",
  unavailable: "未检测到麦克风，改用文字进行",
  unknown: "无法使用麦克风，改用文字进行",
};

function VoiceStart({ application, title }: { application: number; title: string }) {
  const navigate = useNavigate();
  // 没配百炼语音的密钥就不能开始（密钥在设置 · 连接里填）
  const keyReady = useQuery({ queryKey: ["voice-key"], queryFn: () => Voice.keyStatus() }).data?.configured;
  const [phase, setPhase] = useState<Phase>({ kind: "preparing" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const prepared = useRef(false);
  const sessionRef = useRef(""); // 播放回执要带会话编号，会话在播放建好之后才有

  useEffect(() => {
    if (prepared.current) return;
    prepared.current = true;
    Voice.prepare({ applicationId: application || undefined })
      .then((estimate) => setPhase({ kind: "quote", estimate }))
      .catch((e) => setPhase({ kind: "error", message: message(e) }));
  }, [application]);

  const toText = (id: number, notice?: string) =>
    setPhase({ kind: "text", id, handoff: { turns: [], pending: "", voiceCost: 0, notice, startedAt: Date.now() } });

  // 「开始」：在这次点击里建好播放（WebKit 只允许用户操作后出声），再问麦克风
  const start = async (id: number) => {
    setBusy(true);
    setError(undefined);
    const playback = new Playback(
      (utterance, at) => {
        if (sessionRef.current) Voice.markPlayback(sessionRef.current, utterance, at).catch(() => {});
      },
      (utterance, at) => {
        if (sessionRef.current) Voice.markPlaybackDoneAt(sessionRef.current, utterance, at).catch(() => {});
      },
    );
    const mic = await openMicrophone();
    try {
      const result = await Voice.startPrepared(id, mic.state);
      if (result.state === "voice" && mic.stream) {
        sessionRef.current = result.sessionId;
        setPhase({ kind: "voice", id, sessionId: result.sessionId, capture: new Capture(mic.stream), playback });
        return;
      }
      mic.stream?.getTracks().forEach((t) => t.stop());
      await playback.close();
      toText(result.interviewId || id, micNotice[mic.state] || undefined);
    } catch (e) {
      mic.stream?.getTracks().forEach((t) => t.stop());
      await playback.close();
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  if (phase.kind === "voice")
    return (
      <MockVoice
        id={phase.id}
        sessionId={phase.sessionId}
        title={title}
        capture={phase.capture}
        playback={phase.playback}
        onFallback={(handoff) => setPhase({ kind: "text", id: phase.id, handoff })}
      />
    );
  if (phase.kind === "text") return <MockText id={phase.id} title={title} handoff={phase.handoff} />;

  const estimate = phase.kind === "quote" ? phase.estimate : undefined;
  return (
    <MockFrame id={estimate?.interviewId ?? 0} title={title}>
      <div className="min-h-0 flex-1 overflow-y-auto px-24 pt-8">
        {phase.kind === "preparing" && <p className="m-0 text-t2">正在准备问题</p>}
        {phase.kind === "error" && <p className="m-0 text-seal">{phase.message}</p>}
        {estimate && (
          <div className="max-w-120">
            <h2 className="m-0 text-lg leading-7 font-semibold">实时语音模拟面试</h2>
            <dl className="mt-6 mb-0 grid grid-cols-[96px_1fr] gap-x-4 gap-y-3">
              <dt className="text-t2">预计花费</dt>
              <dd className="m-0 tabular-nums">
                {yuan(estimate.totalMicroCny)}
                <span className="text-t2">
                  {" "}
                  · 面试官 {estimate.realtimePriceKnown ? yuan(estimate.voiceMicroCny) : "单价未知"} · 主考官 {yuan(estimate.modelMicroCny)}
                </span>
              </dd>
              <dt className="text-t2">本月剩余</dt>
              <dd className="m-0 tabular-nums">{yuan(estimate.remainingMicroCny)}</dd>
            </dl>
            {!estimate.canStart && <p className="mt-4 mb-0 text-seal">本月剩余额度不足以开始语音模拟</p>}
            {keyReady === false && (
              <p className="mt-4 mb-0 flex items-center gap-2">
                <span className="text-seal">未配置百炼语音密钥</span>
                <Button variant="text" onClick={() => navigate("/settings/connections")}>
                  前往设置
                </Button>
              </p>
            )}
            <div className="mt-6 flex gap-2">
              <Button
                variant="primary"
                disabled={busy || !estimate.canStart || keyReady === false}
                onClick={() => void start(estimate.interviewId)}
              >
                {busy ? "正在连接" : "开始"}
              </Button>
              <Button
                variant="text"
                disabled={busy}
                onClick={async () => {
                  // 不用语音：同一场直接走文字（告诉 V 不开麦克风，它会放掉这场的报价）
                  await Voice.startPrepared(estimate.interviewId, "unavailable").catch(() => {});
                  toText(estimate.interviewId);
                }}
              >
                改用文字
              </Button>
            </div>
            {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
          </div>
        )}
      </div>
    </MockFrame>
  );
}
