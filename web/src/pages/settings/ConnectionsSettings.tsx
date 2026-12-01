// 设置 · 连接（原型 r6/settings-github、r12/settings-github-tip）：
// 邮箱（PRG-01）：IMAP 加授权码，接 QQ、163、Gmail、学校邮箱。
// GitHub（GH-01、09）：细粒度只读令牌，连接时先校验；断开时删掉本机令牌。
// Jev（ADJ-01、03，11-30 加）：网申里的小决定和级别 3 的提交闸门；保存时不校验（校验要花钱），删掉时网申级别 3 降回 1。
// 授权码、令牌和密钥只存在本机的密钥文件里；输入框是密码框，提交后清空。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, Check, Mail, Scale, ShieldCheck, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ConfirmButton } from "@/components/confirm-button";
import { GitHubMark } from "@/components/github-mark";
import { InfoTip } from "@/components/info-tip";
import { Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type Account, Applications, GitHub, Mail as mailApi, Voice, Web } from "@/mygo";
import { message } from "@/pages/profile/catalog";

type Provider = "qq" | "163" | "gmail" | "custom";

const providers: { value: Provider; label: string }[] = [
  { value: "qq", label: "QQ 邮箱" },
  { value: "163", label: "163 邮箱" },
  { value: "gmail", label: "Gmail" },
  { value: "custom", label: "学校邮箱" },
];

// 小提示：要去邮箱网页版操作的步骤（核对于 2026-11-30）
const tips: Record<Exclude<Provider, "custom">, { title: string; steps: string[]; link: string; key: string }> = {
  qq: {
    title: "获取 QQ 邮箱授权码",
    steps: ["在网页版 QQ 邮箱打开「设置 → 账号」", "开启 IMAP/SMTP 服务，按提示完成安全验证", "复制生成的授权码，粘贴到这里"],
    link: "mail.qq.com",
    key: "mail.qq",
  },
  "163": {
    title: "获取 163 邮箱授权码",
    steps: ["在网页版 163 邮箱打开「设置 → POP3/SMTP/IMAP」", "开启 IMAP 服务，新增一个授权码", "复制授权码，粘贴到这里"],
    link: "help.mail.163.com",
    key: "mail.163",
  },
  gmail: {
    title: "获取 Gmail 应用专用密码",
    steps: ["为 Google 账号开启两步验证", "在 Google 账号的「应用专用密码」页生成一个密码", "复制 16 位密码，粘贴到这里"],
    link: "support.google.com/accounts/answer/185833",
    key: "mail.gmail",
  },
};

function when(ms: number) {
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === new Date().toDateString()) return `今天 ${hm}`;
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, "0")} ${hm}`;
}

export function ConnectionsSettings() {
  const accounts = useQuery({
    queryKey: ["mail", "accounts"],
    queryFn: () => mailApi.list(),
    meta: { tables: ["mail_accounts", "settings", "tasks"] },
  });
  const [adding, setAdding] = useState(false);
  const list = accounts.data ?? [];
  const showForm = adding || (accounts.isSuccess && list.length === 0);

  return (
    <div>
      <Title>连接</Title>
      {accounts.isError && <p className="mt-4 mb-0 text-seal">{message(accounts.error)}</p>}
      {list.map((a) => (
        <AccountRow key={a.id} account={a} />
      ))}
      {showForm ? (
        <AddForm first={list.length === 0} onDone={() => setAdding(false)} />
      ) : (
        <Button variant="text" className="mt-3 ml-9" onClick={() => setAdding(true)}>
          添加邮箱
        </Button>
      )}
      <GitHubConnection />
      <JevConnection />
      <VoiceConnection />
      <Section title="发送给模型的内容">
        <ul className="m-0 mt-3 flex list-none flex-col gap-2 p-0 pl-8">
          <SentLine icon={<Check className="size-[18px] stroke-[1.5]" />}>所选仓库的代码、README 和提交说明</SentLine>
          <SentLine icon={<ShieldCheck className="size-[18px] stroke-[1.5]" />}>密钥、令牌、密码替换为占位符后再发送</SentLine>
          <SentLine muted icon={<X className="size-[18px] stroke-[1.5]" />}>
            .env 与证书文件、依赖目录、构建产物、二进制文件
          </SentLine>
        </ul>
      </Section>
      <Section title="发送给 Jev 的内容">
        <ul className="m-0 mt-3 flex list-none flex-col gap-2 p-0 pl-8">
          <SentLine icon={<Check className="size-[18px] stroke-[1.5]" />}>网申页面上的标签、按钮文字和可用的键名</SentLine>
          <SentLine icon={<ShieldCheck className="size-[18px] stroke-[1.5]" />}>字段状态和提交前检查的结论，脱敏后发送</SentLine>
          <SentLine muted icon={<X className="size-[18px] stroke-[1.5]" />}>
            登记的个人信息、下拉选项文字、cookie 与登录状态
          </SentLine>
        </ul>
      </Section>
    </div>
  );
}

function SentLine({ icon, muted, children }: { icon: ReactNode; muted?: boolean; children: ReactNode }) {
  return (
    <li className={muted ? "flex items-center gap-3 text-t2" : "flex items-center gap-3"}>
      <span className="text-t2">{icon}</span>
      {children}
    </li>
  );
}

// 生成细粒度令牌的五步（设计「连上 GitHub」的小提示，核对于 2026-11-29）
const githubSteps = [
  <>
    打开{" "}
    <code className="rounded bg-fill px-1 font-mono text-xs">
      Settings → Developer settings → Personal access tokens → Fine-grained tokens
    </code>
  </>,
  "点 Generate new token，有效期选 90 天",
  "Repository access 选 Only select repositories，勾选要用的仓库",
  "Permissions 中将 Contents 设为 Read-only，Metadata 自动为只读",
  "生成后复制，粘贴到此处",
];

function GitHubConnection() {
  const client = useQueryClient();
  const status = useQuery({
    queryKey: ["github", "status"],
    queryFn: () => GitHub.status(),
    meta: { tables: ["github_repos", "settings"] },
  });
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const st = status.data;
  const refresh = () => client.invalidateQueries({ queryKey: ["github"] });

  const connect = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await GitHub.connect(token.trim());
      setToken("");
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const icon = (
    <span className="grid size-9 place-items-center rounded-[10px] bg-fill text-t2">
      <GitHubMark className="size-[18px]" />
    </span>
  );

  if (st?.connected) {
    return (
      <div className="group mt-6 grid grid-cols-[36px_1fr_auto] items-center gap-x-3">
        {icon}
        <span className="min-w-0">
          <span className="block font-medium">GitHub</span>
          <span className="block truncate text-t2">
            {[st.login, "细粒度令牌", st.token_hint].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className="flex items-center gap-2">
          <span className="hidden group-focus-within:flex group-hover:flex">
            <ConfirmButton
              label="断开"
              armedLabel="确认断开"
              variant="text"
              onConfirm={async () => {
                await GitHub.disconnect();
                await refresh();
              }}
            />
          </span>
          <span className="flex items-center gap-1 text-t2 group-focus-within:hidden group-hover:hidden">
            <Check className="size-4" />
            已连接
          </span>
        </span>
      </div>
    );
  }

  return (
    <>
      <div className="mt-6 grid grid-cols-[36px_1fr] items-center gap-x-3">
        {icon}
        <span>
          <span className="block font-medium">GitHub</span>
          <span className="block text-t2">只读访问，不修改仓库</span>
        </span>
      </div>
      <form
        className="mt-5 ml-12 grid grid-cols-[96px_1fr] items-center gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (token.trim() && !busy) void connect();
        }}
      >
        <span className="flex items-center gap-1 text-t2">
          访问令牌
          <InfoTip
            title="生成 GitHub 访问令牌"
            steps={githubSteps}
            note="组织名下的仓库可能需要组织管理员批准。"
            link="打开 GitHub"
            checked="2026-11-29"
            onOpenLink={() => Web.openOfficialPage("github.token")}
          />
        </span>
        <Input
          className="h-9 max-w-80 font-mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label="访问令牌"
          placeholder="github_pat_…"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <span className="col-start-2 mt-1">
          <Button type="submit" variant="primary" disabled={!token.trim() || busy}>
            {busy ? "连接中" : "连接"}
          </Button>
        </span>
        {error && <span className="col-start-2 text-seal">{error}</span>}
      </form>
    </>
  );
}

// 生成 Jev 密钥（TypeSafe 控制台，核对于 2026-11-30）
const jevSteps = [
  <>登录 TypeSafe 控制台</>,
  <>
    打开 <code className="rounded bg-fill px-1 font-mono text-xs">API Keys</code>，新建一个密钥
  </>,
  <>复制密钥，粘贴到这里</>,
];

function JevConnection() {
  const client = useQueryClient();
  const status = useQuery({ queryKey: ["jev"], queryFn: () => Applications.jevStatus() });
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const st = status.data;
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: ["jev"] }), client.invalidateQueries({ queryKey: ["automation"] })]);

  const icon = (
    <span className="grid size-9 place-items-center rounded-[10px] bg-fill text-t2">
      <Scale className="size-[18px] stroke-[1.5]" />
    </span>
  );

  if (st?.configured) {
    return (
      <div className="group mt-6 grid grid-cols-[36px_1fr_auto] items-center gap-x-3">
        {icon}
        <span className="min-w-0">
          <span className="block font-medium">Jev</span>
          <span className="block truncate text-t2">{["网申决策", st.key_hint].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="flex items-center gap-2">
          <span className="hidden group-focus-within:flex group-hover:flex">
            <ConfirmButton
              label="删除"
              armedLabel="确认删除"
              variant="text"
              onConfirm={async () => {
                await Applications.removeJevKey();
                await refresh();
              }}
            />
          </span>
          <span className="flex items-center gap-1 text-t2 group-focus-within:hidden group-hover:hidden">
            <Check className="size-4" />
            已配置
          </span>
        </span>
      </div>
    );
  }

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await Applications.saveJevKey(key.trim());
      setKey("");
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mt-6 grid grid-cols-[36px_1fr] items-center gap-x-3">
        {icon}
        <span>
          <span className="block font-medium">Jev</span>
          <span className="block text-t2">网申中的选项判断与提交闸门</span>
        </span>
      </div>
      <form
        className="mt-5 ml-12 grid grid-cols-[96px_1fr] items-center gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (key.trim() && !busy) void save();
        }}
      >
        <span className="flex items-center gap-1 text-t2">
          密钥
          <InfoTip
            title="生成 Jev 密钥"
            steps={jevSteps}
            note="按输入量以美元计费，在本月花费中单列。"
            link="打开 TypeSafe 控制台"
            checked="2026-11-30"
            onOpenLink={() => Web.openOfficialPage("jev.api_key")}
          />
        </span>
        <Input
          className="h-9 max-w-80 font-mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label="Jev 密钥"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <span className="col-start-2 mt-1">
          <Button type="submit" variant="primary" disabled={!key.trim() || busy}>
            保存
          </Button>
        </span>
        {error && <span className="col-start-2 text-seal">{error}</span>}
      </form>
    </>
  );
}

const bailianSteps = [
  <>打开百炼控制台（华北 2 北京）的 API Key 页面，点「创建 API Key」，归属业务空间选默认业务空间</>,
  <>创建后立即复制密钥，关闭弹窗后只能看到脱敏值</>,
  <>在控制台首页点右上角的图标，复制「业务空间 ID」</>,
];

// 设置 · 连接 · 百炼语音：实时语音模拟面试的 API Key 和业务空间 ID，存在本机密钥文件，不进数据库
function VoiceConnection() {
  const client = useQueryClient();
  const status = useQuery({ queryKey: ["voice-key"], queryFn: () => Voice.keyStatus() });
  const [key, setKey] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const st = status.data;
  const refresh = () => client.invalidateQueries({ queryKey: ["voice-key"] });

  const icon = (
    <span className="grid size-9 place-items-center rounded-[10px] bg-fill text-t2">
      <AudioLines className="size-[18px] stroke-[1.5]" />
    </span>
  );

  if (st?.configured) {
    return (
      <div className="group mt-6 grid grid-cols-[36px_1fr_auto] items-center gap-x-3">
        {icon}
        <span className="min-w-0">
          <span className="block font-medium">百炼语音</span>
          <span className="block truncate text-t2">{["实时语音面试", st.key_hint].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="flex items-center gap-2">
          <span className="hidden group-focus-within:flex group-hover:flex">
            <ConfirmButton
              label="删除"
              armedLabel="确认删除"
              variant="text"
              onConfirm={async () => {
                await Voice.removeKey();
                await refresh();
              }}
            />
          </span>
          <span className="flex items-center gap-1 text-t2 group-focus-within:hidden group-hover:hidden">
            <Check className="size-4" />
            已配置
          </span>
        </span>
      </div>
    );
  }

  const ready = key.trim() !== "" && workspace.trim() !== "" && !busy;
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await Voice.saveKey(key.trim(), workspace.trim());
      setKey("");
      setWorkspace("");
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mt-6 grid grid-cols-[36px_1fr] items-center gap-x-3">
        {icon}
        <span>
          <span className="block font-medium">百炼语音</span>
          <span className="block text-t2">实时语音模拟面试</span>
        </span>
      </div>
      <form
        className="mt-5 ml-12 grid grid-cols-[96px_1fr] items-center gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void save();
        }}
      >
        <span className="flex items-center gap-1 text-t2">
          密钥
          <InfoTip
            title="获取百炼 API Key 和业务空间 ID"
            steps={bailianSteps}
            note="按百炼的语音单价计费，计入每月花费上限。"
            link="打开百炼控制台"
            checked="2026-11-30"
            onOpenLink={() => Web.openOfficialPage("bailian.api_key")}
          />
        </span>
        <Input
          className="h-9 max-w-80 font-mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label="百炼 API Key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <span className="text-t2">业务空间 ID</span>
        <Input
          className="h-9 max-w-80 font-mono"
          autoComplete="off"
          spellCheck={false}
          aria-label="业务空间 ID"
          value={workspace}
          onChange={(e) => setWorkspace(e.target.value)}
        />
        <span className="col-start-2 mt-1">
          <Button type="submit" variant="primary" disabled={!ready}>
            保存
          </Button>
        </span>
        {error && <span className="col-start-2 text-seal">{error}</span>}
      </form>
    </>
  );
}

function AccountRow({ account }: { account: Account }) {
  const client = useQueryClient();
  const [error, setError] = useState<string>();
  const failed = account.last_error !== "";
  const refresh = () => client.invalidateQueries({ queryKey: ["mail"] });

  return (
    <div className="group mt-6 grid grid-cols-[36px_1fr_auto] items-center gap-x-3">
      <span className="grid size-9 place-items-center rounded-[10px] bg-fill text-t2">
        <Mail className="size-[18px] stroke-[1.5]" />
      </span>
      <span className="min-w-0">
        <span className="block font-medium">邮箱</span>
        <span className="block truncate text-t2">
          {failed
            ? account.last_error
            : [account.address, "IMAP 授权码", account.synced_at ? `收取于 ${when(account.synced_at)}` : ""]
                .filter(Boolean)
                .join(" · ")}
        </span>
      </span>
      <span className="flex items-center gap-2">
        <span className="hidden gap-1 group-focus-within:flex group-hover:flex">
          <Button
            variant="text"
            onClick={async () => {
              setError(undefined);
              try {
                await mailApi.collectNow(account.id);
              } catch (e) {
                setError(message(e));
              }
            }}
          >
            立即收取
          </Button>
          <ConfirmButton
            label="断开"
            armedLabel="确认断开"
            variant="text"
            onConfirm={async () => {
              await mailApi.delete(account.id);
              await refresh();
            }}
          />
        </span>
        {!failed && (
          <span className="flex items-center gap-1 text-t2 group-focus-within:hidden group-hover:hidden">
            <Check className="size-4" />
            已连接
          </span>
        )}
      </span>
      {error && <span className="col-start-2 col-end-4 mt-1 text-seal">{error}</span>}
    </div>
  );
}

function AddForm({ first, onDone }: { first: boolean; onDone: () => void }) {
  const client = useQueryClient();
  const [provider, setProvider] = useState<Provider>("qq");
  const [address, setAddress] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("993");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const custom = provider === "custom";
  const tip = custom ? undefined : tips[provider];
  const ready = address.includes("@") && code.trim() !== "" && (!custom || host.trim() !== "");

  const connect = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await mailApi.add({
        provider,
        address: address.trim(),
        host: custom ? host.trim() : undefined,
        port: custom ? Number(port) || 993 : undefined,
        auth_code: code,
      });
      setCode("");
      await client.invalidateQueries({ queryKey: ["mail"] });
      onDone();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {first && (
        <div className="mt-6 grid grid-cols-[36px_1fr] items-center gap-x-3">
          <span className="grid size-9 place-items-center rounded-[10px] bg-fill text-t2">
            <Mail className="size-[18px] stroke-[1.5]" />
          </span>
          <span>
            <span className="block font-medium">邮箱</span>
            <span className="block text-t2">读取面试邀请、测评链接、拒信和 Offer，不发送邮件</span>
          </span>
        </div>
      )}
      <form
        className="mt-5 ml-12 grid grid-cols-[96px_1fr] items-center gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void connect();
        }}
      >
        <span className="text-t2">服务</span>
        <span>
          <Segmented value={provider} options={providers} onChange={setProvider} />
        </span>
        <span className="text-t2">地址</span>
        <Input
          className="h-9 max-w-80"
          type="email"
          autoComplete="off"
          aria-label="邮箱地址"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
        {custom && (
          <>
            <span className="text-t2">IMAP 服务器</span>
            <span className="flex max-w-80 gap-2">
              <Input
                className="h-9 flex-1 font-mono"
                aria-label="IMAP 服务器"
                value={host}
                onChange={(e) => setHost(e.target.value)}
              />
              <Input
                className="h-9 w-20 font-mono"
                aria-label="端口"
                inputMode="numeric"
                value={port}
                onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))}
              />
            </span>
          </>
        )}
        <span className="flex items-center gap-1 text-t2">
          {provider === "gmail" ? "应用专用密码" : "授权码"}
          {tip && (
            <InfoTip
              title={tip.title}
              steps={tip.steps}
              link={tip.link}
              checked="2026-11-30"
              onOpenLink={() => Web.openOfficialPage(tip.key)}
            />
          )}
        </span>
        <Input
          className="h-9 max-w-80 font-mono"
          type="password"
          autoComplete="off"
          aria-label={provider === "gmail" ? "应用专用密码" : "授权码"}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <span className="col-start-2 mt-1 flex items-center gap-2">
          <Button type="submit" variant="primary" disabled={!ready || busy}>
            {busy ? "连接中" : "连接"}
          </Button>
          {!first && (
            <Button type="button" variant="text" onClick={onDone}>
              取消
            </Button>
          )}
        </span>
        {error && <span className="col-start-2 text-seal">{error}</span>}
      </form>
    </>
  );
}
