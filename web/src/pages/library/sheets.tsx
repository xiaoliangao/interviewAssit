// 面经页的弹出表单：导入个人面经、添加或编辑题目、查看个人面经正文。
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ConfirmButton } from "@/components/confirm-button";
import { Segmented } from "@/components/segmented";
import { Sheet } from "@/components/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { events, Library, type PersonalNote, type QuestionDetail } from "@/mygo";
import { message } from "@/pages/profile/catalog";
import { day, kindOptions, type QuestionKind } from "./shared";

const area =
  "block w-full resize-none rounded-lg bg-fill px-3 py-2 leading-6 outline-none focus:bg-raised focus:shadow-[0_0_0_1.5px_var(--t1)]";

function Label({ children }: { children: string }) {
  return <div className="mt-5 mb-2 font-semibold">{children}</div>;
}

export function ImportSheet({
  applicationId,
  open,
  onOpenChange,
}: {
  applicationId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // 录音导入（R12）：选文件后在后台转写、提炼，这里只跟着任务状态显示一行
  const [recording, setRecording] = useState<number>();

  useEffect(() => {
    if (open) {
      setText("");
      setError(undefined);
      setRecording(undefined);
    }
  }, [open]);

  useEffect(() => {
    if (!recording) return;
    const check = async () => {
      const st = await Library.recordingStatus(recording);
      if (st.state === "done") {
        await client.invalidateQueries({ queryKey: ["library"] });
        onOpenChange(false);
      } else if (st.state === "waiting_user" || st.state === "failed") {
        setRecording(undefined);
        setError(st.error || "录音导入未完成");
      }
    };
    void check().catch((e) => setError(message(e)));
    return events.dataChanged.on((c) => {
      if (c.table === "tasks" && c.id === recording) void check().catch((e) => setError(message(e)));
    });
  }, [recording, client, onOpenChange]);

  const chooseRecording = async () => {
    setError(undefined);
    try {
      const task = await Library.importRecording(applicationId);
      if (task) setRecording(task);
    } catch (e) {
      setError(message(e));
    }
  };

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await Library.importPersonal(applicationId, text);
      await client.invalidateQueries({ queryKey: ["library"] });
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
      title="导入个人面经"
      actions={
        <>
          <Button variant="text" className="mr-auto -ml-4" disabled={busy || !!recording} onClick={chooseRecording}>
            导入录音…
          </Button>
          <Button onClick={() => onOpenChange(false)}>取消</Button>
          <Button variant="primary" disabled={busy || text.trim() === ""} onClick={save}>
            {busy ? "导入中" : "导入"}
          </Button>
        </>
      }
    >
      <Label>面经正文</Label>
      <textarea
        aria-label="面经正文"
        rows={10}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className={area}
      />
      {recording && <p className="mt-3 mb-0 text-t2">正在转写录音，完成后自动导入，可以关闭此窗口</p>}
      {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
    </Sheet>
  );
}

export function QuestionSheet({
  open,
  onOpenChange,
  applicationId,
  question,
  onDeleted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationId?: number;
  question?: QuestionDetail; // 给了就是编辑
  onDeleted?: () => void;
}) {
  const client = useQueryClient();
  const [kind, setKind] = useState<QuestionKind>("basics");
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState("");
  const [links, setLinks] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    setKind((kindOptions.find((k) => k.value === question?.kind)?.value ?? "basics") as QuestionKind);
    setText(question?.text ?? "");
    setAnswer(question?.answer ?? "");
    setLinks((question?.sources ?? []).join("\n"));
    setError(undefined);
  }, [open, question]);

  const input = () => ({
    application_id: question ? undefined : applicationId,
    kind,
    text: text.trim(),
    answer: answer.trim(),
    sources: links
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean),
    claims: question?.claims,
  });

  const run = async (fn: () => Promise<unknown>, close: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["library"] });
      close();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(
      () => (question ? Library.updateQuestion(question.id, input()) : Library.addQuestion(input())),
      () => onOpenChange(false),
    );

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={question ? "编辑题目" : "添加题目"}
      actions={
        <>
          {question && (
            <span className="mr-auto">
              <ConfirmButton
                label="删除"
                armedLabel="确认删除"
                variant="text"
                disabled={busy}
                onConfirm={() =>
                  run(
                    () => Library.deleteQuestion(question.id),
                    () => {
                      onOpenChange(false);
                      onDeleted?.();
                    },
                  )
                }
              />
            </span>
          )}
          <Button onClick={() => onOpenChange(false)}>取消</Button>
          <Button variant="primary" disabled={busy || text.trim() === ""} onClick={save}>
            保存
          </Button>
        </>
      }
    >
      <Label>类别</Label>
      <Segmented value={kind} options={[...kindOptions]} onChange={setKind} />
      <Label>题目</Label>
      <textarea aria-label="题目" rows={2} value={text} onChange={(e) => setText(e.target.value)} className={area} />
      <Label>答案</Label>
      <textarea aria-label="答案" rows={5} value={answer} onChange={(e) => setAnswer(e.target.value)} className={area} />
      <Label>链接</Label>
      {kind === "coding" ? (
        <Input
          className="h-9 font-mono"
          aria-label="链接"
          value={links}
          onChange={(e) => setLinks(e.target.value)}
        />
      ) : (
        <textarea
          aria-label="链接"
          rows={2}
          value={links}
          onChange={(e) => setLinks(e.target.value)}
          className={`${area} font-mono`}
        />
      )}
      {error && <p className="mt-3 mb-0 text-seal">{error}</p>}
    </Sheet>
  );
}

export function NoteSheet({
  note,
  onOpenChange,
}: {
  note?: PersonalNote;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Sheet
      open={!!note}
      onOpenChange={onOpenChange}
      title="个人面经"
      className="w-[min(560px,calc(100vw-32px))]"
      actions={<Button onClick={() => onOpenChange(false)}>关闭</Button>}
    >
      {note && (
        <>
          <div className="mt-1 text-t2 tabular-nums">{day(note.created_at)}</div>
          <p className="mt-4 mb-0 leading-6 whitespace-pre-wrap">{note.body || note.summary}</p>
        </>
      )}
    </Sheet>
  );
}
