// 资料 · 附件（SET-09）：简历、成绩单、证书、作品集、证明材料，存在本机数据目录里。
// 网申上传时按字段匹配（第 9 步）；证明材料也可以作为某条经历的出处。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Paperclip, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { ConfirmButton } from "@/components/confirm-button";
import { FieldRow, FieldTable } from "@/components/field-table";
import { Empty, GroupLabel, ListDetail, Row, Title } from "@/components/layout";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { type Attachment, Profile } from "@/mygo";
import { attachmentKindLabel, message } from "./catalog";

const kinds = Object.keys(attachmentKindLabel);

export const fileSize = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 * 1024
      ? `${Math.round(n / 1024)} KB`
      : `${(n / 1024 / 1024).toFixed(1)} MB`;
const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function AttachmentsTab({
  selected: sel,
  toolbar,
}: {
  selected?: string;
  toolbar: ReactNode;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const list = useQuery({
    queryKey: ["attachments"],
    queryFn: () => Profile.attachments(),
    meta: { tables: ["attachments"] },
  });
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [error, setError] = useState<string>();
  const all = list.data ?? [];
  const current =
    all.find((a) => a.id === Number(sel)) ?? (sel ? undefined : all[0]);

  const add = async (kind: string) => {
    setError(undefined);
    try {
      const added = await Profile.addAttachments(kind);
      await client.invalidateQueries({ queryKey: ["attachments"] });
      const first = added?.[0];
      if (first) navigate(`/profile/attachments/${first.id}`);
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <ListDetail
      hasSelection={!!sel}
      onBack={() => navigate("/profile/attachments")}
      listToolbar={
        <>
          {toolbar}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="icon"
                className="no-drag"
                aria-label="添加附件"
                title="添加附件"
              >
                <Plus />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              {kinds.map((k) => (
                <DropdownMenuItem key={k} onSelect={() => void add(k)}>
                  {attachmentKindLabel[k]}…
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
      detailToolbar={
        <div ref={setActions} className="no-drag flex items-center gap-2" />
      }
      list={
        all.length === 0 ? (
          <Empty>
            {list.error
              ? `读不到附件：${message(list.error)}`
              : error || "还没有附件"}
          </Empty>
        ) : (
          <>
            {kinds.map((k) => {
              const rows = all.filter((a) => a.kind === k);
              if (rows.length === 0) return null;
              return (
                <section key={k}>
                  <GroupLabel count={rows.length}>
                    {attachmentKindLabel[k]}
                  </GroupLabel>
                  <div className="flex flex-col gap-1">
                    {rows.map((a) => (
                      <Row
                        key={a.id}
                        selected={a.id === current?.id}
                        onClick={() => navigate(`/profile/attachments/${a.id}`)}
                        title={a.title}
                        sub={`${fileSize(a.size)} · ${ymd(a.created_at)}`}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
            {error && <p className="mt-4 px-3">{error}</p>}
          </>
        )
      }
      detail={
        current ? (
          <AttachmentDetail
            key={current.id}
            attachment={current}
            actions={actions}
            onDeleted={() => navigate("/profile/attachments")}
          />
        ) : (
          <Empty>
            <Paperclip className="size-6 stroke-[1.5] text-t2" />
          </Empty>
        )
      }
    />
  );
}

function AttachmentDetail({
  attachment: a,
  actions,
  onDeleted,
}: {
  attachment: Attachment;
  actions: HTMLElement | null;
  onDeleted: () => void;
}) {
  const client = useQueryClient();
  const [title, setTitle] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [armed, setArmed] = useState(false);

  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await client.invalidateQueries({ queryKey: ["attachments"] });
      after?.();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {actions &&
        createPortal(
          <>
            <ConfirmButton
              label="删除"
              armedLabel="确认删除"
              variant="text"
              disabled={busy}
              onArmedChange={setArmed}
              onConfirm={() =>
                act(() => Profile.deleteAttachment(a.id), onDeleted)
              }
            />
            <Button
              variant="text"
              disabled={busy}
              onClick={() => void act(() => Profile.revealAttachment(a.id))}
            >
              在访达中显示
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void act(() => Profile.openAttachment(a.id))}
            >
              打开
            </Button>
          </>,
          actions,
        )}
      {armed && (
        <p className="mt-0 mb-6 text-t2">作为经历出处的引用会一并删除。</p>
      )}
      {title === undefined ? (
        <button
          type="button"
          className="text-left outline-none focus-visible:outline-2 focus-visible:outline-t1"
          title="重命名"
          onClick={() => setTitle(a.title)}
        >
          <Title meta={attachmentKindLabel[a.kind] ?? a.kind}>{a.title}</Title>
        </button>
      ) : (
        <form
          className="flex max-w-[480px] gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(
              () => Profile.renameAttachment(a.id, title.trim()),
              () => setTitle(undefined),
            );
          }}
        >
          <Input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="名称"
          />
          <Button
            type="button"
            variant="text"
            onClick={() => setTitle(undefined)}
          >
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !title.trim()}
          >
            保存
          </Button>
        </form>
      )}
      <FieldTable className="mt-8">
        <FieldRow label="大小">{fileSize(a.size)}</FieldRow>
        <FieldRow label="添加时间">{ymd(a.created_at)}</FieldRow>
      </FieldTable>
      {error && <p className="mt-6 mb-0">{error}</p>}
    </div>
  );
}
