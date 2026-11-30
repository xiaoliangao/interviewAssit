// 第一次打开（SET-08，原型 r5-onboarding）：三步，模型、经历、目标；不强制摸底面试。
// 每一步都能跳过；三步都做完或最后一步跳过就进 App，之后不再出现（profile.onboarding_dismissed）。
// 「经历」导入旧简历后，切出来的条目在这一屏里勾选（和资料页共用 ImportReview）。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
import { Title } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Intake, type OnboardingState, Profile, type TargetEdit } from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { ImportReview } from "@/pages/profile/ImportReview";
import { TargetForm } from "@/pages/profile/Target";
import { ModelSetup } from "@/pages/settings/Models";

type Step = "model" | "experience" | "target";
const steps: { value: Step; label: string }[] = [
  { value: "model", label: "模型" },
  { value: "experience", label: "经历" },
  { value: "target", label: "目标" },
];

export function useOnboarding() {
  return useQuery({
    queryKey: ["onboarding"],
    queryFn: () => Profile.onboarding(),
    meta: { tables: ["settings", "claims", "targets"] },
  });
}

export function Onboarding({
  state,
  onFinish,
}: {
  state: OnboardingState;
  onFinish: () => void;
}) {
  const client = useQueryClient();
  const [step, setStep] = useState<Step>(() =>
    !state.model ? "model" : !state.experience ? "experience" : "target",
  );
  const done: Record<Step, boolean> = {
    model: state.model,
    experience: state.experience,
    target: state.target,
  };
  const finish = async () => {
    await Profile.dismissOnboarding().catch(() => {});
    await client.invalidateQueries({ queryKey: ["onboarding"] });
    onFinish();
  };
  const next = () => {
    const i = steps.findIndex((s) => s.value === step);
    if (i + 1 < steps.length) setStep(steps[i + 1]!.value);
    else void finish();
  };

  return (
    <div className="flex h-full flex-col bg-bg">
      <header className="drag grid h-14 flex-none grid-cols-[1fr_auto_1fr] items-center px-5">
        <span />
        <ol className="m-0 flex list-none items-center gap-3 p-0 text-t2">
          {steps.map((s, i) => {
            const now = s.value === step;
            const ok = done[s.value] && !now;
            return (
              <Fragment key={s.value}>
                {i > 0 && (
                  <span className="h-px w-8 bg-[var(--scroll)]" aria-hidden />
                )}
                <li
                  className={cn(
                    "flex items-center gap-2",
                    now && "font-medium text-t1",
                  )}
                >
                  <span
                    className={cn(
                      "num grid size-5 place-items-center rounded-full text-xs",
                      now || ok ? "bg-t1 text-on-ink" : "bg-fill",
                    )}
                  >
                    {ok ? <Check className="size-3 stroke-[2.5]" /> : i + 1}
                  </span>
                  {s.label}
                </li>
              </Fragment>
            );
          })}
        </ol>
        <span />
      </header>
      <div className="min-h-0 flex-1">
        {step === "model" && (
          <Centered
            foot={
              <>
                <Button variant="text" onClick={next}>
                  跳过
                </Button>
                <Button
                  variant="primary"
                  disabled={!state.model}
                  onClick={next}
                >
                  下一步
                </Button>
              </>
            }
          >
            <Title>模型</Title>
            <ModelSetup />
          </Centered>
        )}
        {step === "experience" && <ExperienceStep onNext={next} />}
        {step === "target" && (
          <TargetStep
            onDone={() => void finish()}
            onSkip={() => void finish()}
          />
        )}
      </div>
    </div>
  );
}

function Centered({
  children,
  foot,
}: {
  children: ReactNode;
  foot?: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[640px] px-8 pt-6 pb-12">{children}</div>
      </div>
      {foot && (
        <div className="mx-auto flex w-full max-w-[640px] flex-none justify-end gap-2 px-8 pb-8">
          {foot}
        </div>
      )}
    </div>
  );
}

// 经历：导入旧简历（或贴一段文字），切完在这一屏勾选；已经有没处理完的导入就直接接着看
function ExperienceStep({ onNext }: { onNext: () => void }) {
  const imports = useQuery({
    queryKey: ["imports"],
    queryFn: () => Intake.list(),
    meta: { tables: ["imports"] },
  });
  const [id, setId] = useState<number>();
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const open = id ?? imports.data?.find((im) => im.status !== "failed")?.id;

  if (open)
    return (
      <ImportReview key={open} id={open} onDone={onNext} onLater={onNext} />
    );

  const run = async (fn: () => Promise<{ id: number } | null | undefined>) => {
    setBusy(true);
    setError(undefined);
    try {
      const im = await fn();
      if (im) setId(im.id);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Centered
      foot={
        <Button variant="text" onClick={onNext}>
          跳过
        </Button>
      }
    >
      <Title>经历</Title>
      {pasting ? (
        <form
          className="mt-8 flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => Intake.paste(text));
          }}
        >
          <textarea
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label="经历原文"
            rows={12}
            className="resize-none rounded-lg bg-fill px-4 py-3 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1"
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="text"
              onClick={() => setPasting(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !text.trim()}
            >
              提取
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-8 flex gap-2">
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void run(() => Intake.chooseFile())}
          >
            导入简历
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => setPasting(true)}
          >
            贴一段文字
          </Button>
        </div>
      )}
      {error && <p className="mt-4 mb-0">{error}</p>}
    </Centered>
  );
}

// 目标：岗位方向、求职类型和这个类型的字段，一次建好
function TargetStep({
  onDone,
  onSkip,
}: {
  onDone: () => void;
  onSkip: () => void;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const blank = {
    id: 0,
    name: "",
    job_type: "campus",
    prefs: {},
    master_id: 0,
    ordinal: 0,
    created_at: 0,
    updated_at: 0,
  };
  const save = async (edit: TargetEdit) => {
    setBusy(true);
    setError(undefined);
    try {
      const t = await Profile.createTarget(
        edit.name ?? "",
        edit.job_type ?? "campus",
      );
      if (Object.keys(edit.prefs ?? {}).length > 0)
        await Profile.updateTarget(t.id, { prefs: edit.prefs });
      await client.invalidateQueries({ queryKey: ["targets"] });
      onDone();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Centered>
      <Title>目标</Title>
      <div className="mt-8">
        <TargetForm
          target={blank}
          busy={busy}
          onCancel={onSkip}
          cancelLabel="跳过"
          onSave={save}
          submitLabel="完成"
        />
      </div>
      {error && <p className="mt-4 mb-0">{error}</p>}
    </Centered>
  );
}
