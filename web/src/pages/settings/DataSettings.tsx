// 设置 · 数据与备份（MIG-04）：每天第一次打开 App 时（常驻菜单栏时每 24 小时）备份一次，留最近 14 份；
// 备份到你指定的文件夹（backup_dir），默认在 App 的数据目录里。界面上不出现路径，只写文件夹名。
// 密钥文件不在备份里（PRIV-08）：备份只有数据库、简历快照、面试转写和附件。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Button } from "@/components/ui/button";
import { DataSettings as Data } from "@/mygo";
import { message } from "@/pages/profile/catalog";

const pad = (n: number) => String(n).padStart(2, "0");

function when(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function DataSettings() {
  const client = useQueryClient();
  const info = useQuery({
    queryKey: ["backups"],
    queryFn: () => Data.backups(),
    meta: { tables: ["settings"] },
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (f: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await f();
    } catch (e) {
      setError(message(e));
    } finally {
      await client.invalidateQueries({ queryKey: ["backups"] });
    }
  };
  const b = info.data;

  return (
    <div>
      <Title>数据与备份</Title>
      {(error ?? info.error) && (
        <p className="mt-4 mb-0 text-seal">{error ?? message(info.error)}</p>
      )}
      <Section title="备份" aside="每天一次 · 保留最近 14 份">
        <div className="mt-3 grid grid-cols-[112px_1fr] items-center gap-x-3 gap-y-3">
          <span className="text-t2">位置</span>
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">{b ? b.folder || "默认位置" : ""}</span>
            <Button size="sm" variant="text" onClick={() => run(() => Data.chooseBackupFolder())}>
              更改
            </Button>
            <Button size="sm" variant="text" onClick={() => run(() => Data.openBackupFolder())}>
              打开
            </Button>
            {b?.folder && (
              <Button size="sm" variant="text" onClick={() => run(() => Data.useDefaultBackupFolder())}>
                恢复默认
              </Button>
            )}
          </span>
          <span className="text-t2">最近一次</span>
          <span className="num">
            {b ? (b.last_at ? `${when(b.last_at)} · 共 ${b.count} 份` : "尚无备份") : ""}
          </span>
          <span />
          <span>
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await run(() => Data.backupNow());
                setBusy(false);
              }}
            >
              {busy ? "备份中" : "立即备份"}
            </Button>
          </span>
        </div>
      </Section>
      <Section title="备份里的内容">
        <ul className="m-0 mt-3 flex list-none flex-col gap-2 p-0">
          <Line icon={<Check className="size-4 stroke-[1.5]" />}>数据库、简历快照、面试转写、附件</Line>
          <Line icon={<X className="size-4 stroke-[1.5]" />} muted>
            密钥文件：API key、邮箱授权码、GitHub 令牌、Jev 密钥
          </Line>
        </ul>
      </Section>
    </div>
  );
}

function Line({ icon, muted, children }: { icon: ReactNode; muted?: boolean; children: ReactNode }) {
  return (
    <li className={muted ? "flex items-center gap-3 text-t2" : "flex items-center gap-3"}>
      <span className="text-t2">{icon}</span>
      {children}
    </li>
  );
}
