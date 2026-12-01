// 助手回复里的常用 Markdown（12-01 加）：链接、裸网址、加粗、行内代码、列表、代码块，标题按加粗的一段显示。
// 模型（qwen 等）习惯输出 Markdown，提示词管不住，由界面兜底。只生成 React 元素，不插 HTML；
// 链接只认 http / https，点了用内置浏览器打开（牛客走「官网与网申」会话，牛客的登录状态在那里）。
import type { ReactNode } from "react";
import { Browser } from "@/mygo";

export type Block =
  | { kind: "p"; text: string }
  | { kind: "h"; text: string }
  | { kind: "code"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[]; start: number };

const FENCE = /^\s*```/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;
const BULLET = /^\s*[-*•]\s+(.*)$/;
// 「1. 」「1) 」后面要有空格，免得把「3.5 GHz」当成列表；「1、」后面可以不空格
const NUMBER = /^\s*(\d{1,3})(?:[.)]\s+|、\s*)(.*)$/;

export function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const at = (k: number) => lines[k] ?? "";
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = at(i);
    if (FENCE.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !FENCE.test(at(i))) body.push(at(i++));
      i++;
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ kind: "h", text: heading[1] ?? "" });
      i++;
      continue;
    }
    if (BULLET.test(line) || NUMBER.test(line)) {
      const ordered = !BULLET.test(line);
      const items: string[] = [];
      while (i < lines.length) {
        const b = BULLET.exec(at(i));
        const n = NUMBER.exec(at(i));
        if (!ordered && b) items.push(b[1] ?? "");
        else if (ordered && n) items.push(n[2] ?? "");
        // 缩进的续行接在上一项后面
        else if (items.length > 0 && /^\s{2,}\S/.test(at(i))) items[items.length - 1] += `\n${at(i).trim()}`;
        else break;
        i++;
      }
      blocks.push(ordered ? { kind: "ol", items, start: Number(NUMBER.exec(line)?.[1] ?? 1) } : { kind: "ul", items });
      continue;
    }
    if (line.trim() === "") {
      i++;
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      at(i).trim() !== "" &&
      !FENCE.test(at(i)) &&
      !HEADING.test(at(i)) &&
      !BULLET.test(at(i)) &&
      !NUMBER.test(at(i))
    )
      para.push(at(i++));
    blocks.push({ kind: "p", text: para.join("\n") });
  }
  return blocks;
}

// 行内：[文字](网址)、**加粗**、`代码`、裸网址、「引用 #N」
const INLINE =
  /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`|(https?:\/\/[^\s<>()[\]，。；、）」"']+)|引用 ?#(\d+)/g;

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; href: string }
  | { kind: "bold"; text: string }
  | { kind: "code"; text: string }
  | { kind: "cite"; id: number };

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  const push = (t: string) => t && out.push({ kind: "text", text: t });
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    push(text.slice(last, at));
    last = at + m[0].length;
    if (m[1] !== undefined) out.push({ kind: "link", text: m[1], href: m[2] ?? "" });
    else if (m[3] !== undefined) out.push({ kind: "bold", text: m[3] });
    else if (m[4] !== undefined) out.push({ kind: "code", text: m[4] });
    else if (m[5] !== undefined) {
      // 句末的英文标点不算网址
      const trail = /[.,;:!?]+$/.exec(m[5])?.[0] ?? "";
      const href = m[5].slice(0, m[5].length - trail.length);
      out.push({ kind: "link", text: href, href });
      push(trail);
    } else out.push({ kind: "cite", id: Number(m[6]) });
  }
  push(text.slice(last));
  return out;
}

function openLink(href: string) {
  const host = (() => {
    try {
      return new URL(href).hostname;
    } catch {
      return "";
    }
  })();
  const session = host === "nowcoder.com" || host.endsWith(".nowcoder.com") ? "jobs" : "normal";
  void Browser.openURL(session, href).catch(() => {});
}

// 列表项的正文：第一行是这一项本身；下面缩进的「- 」行是第二层（模型常写「1. 标题」再缩进列「- 出处」「- 摘要」），
// 其余续行原样接在下面（12-01 加）
function ItemBody({ text, cite }: { text: string; cite: (id: number) => ReactNode }) {
  const [head = "", ...rest] = text.split("\n");
  if (rest.length === 0)
    return (
      <span className="min-w-0 whitespace-pre-wrap">
        <Inlines text={head} cite={cite} />
      </span>
    );
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="whitespace-pre-wrap">
        <Inlines text={head} cite={cite} />
      </span>
      {rest.map((line, k) => {
        const sub = /^[-*•]\s+(.*)$/.exec(line);
        return sub ? (
          <span key={k} className="grid grid-cols-[14px_1fr]">
            <span className="text-t2">·</span>
            <span className="min-w-0 whitespace-pre-wrap">
              <Inlines text={sub[1] ?? ""} cite={cite} />
            </span>
          </span>
        ) : (
          <span key={k} className="whitespace-pre-wrap">
            <Inlines text={line} cite={cite} />
          </span>
        );
      })}
    </span>
  );
}

function Inlines({ text, cite }: { text: string; cite: (id: number) => ReactNode }) {
  return (
    <>
      {parseInline(text).map((part, i) => {
        switch (part.kind) {
          case "text":
            return part.text;
          case "link":
            return (
              <a
                key={i}
                href={part.href}
                title={part.href}
                onClick={(e) => {
                  e.preventDefault();
                  openLink(part.href);
                }}
                className="break-all text-t1 underline decoration-t2 decoration-1 underline-offset-2 outline-none hover:decoration-t1 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-t1"
              >
                {part.text}
              </a>
            );
          case "bold":
            return (
              <strong key={i} className="font-semibold">
                {part.text}
              </strong>
            );
          case "code":
            return (
              <code key={i} className="rounded-sm bg-fill px-1 font-mono text-[0.92em]">
                {part.text}
              </code>
            );
          case "cite":
            return <span key={i}>{cite(part.id)}</span>;
        }
      })}
    </>
  );
}

export function Markdown({ text, cite }: { text: string; cite: (id: number) => ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      {parseBlocks(text).map((b, i) => {
        switch (b.kind) {
          case "p":
            return (
              <p key={i} className="m-0 whitespace-pre-wrap">
                <Inlines text={b.text} cite={cite} />
              </p>
            );
          case "h":
            return (
              <p key={i} className="m-0 font-semibold">
                <Inlines text={b.text} cite={cite} />
              </p>
            );
          case "code":
            return (
              <pre key={i} className="m-0 overflow-x-auto rounded-lg bg-fill px-3 py-2 font-mono text-xs leading-5">
                {b.text}
              </pre>
            );
          case "ul":
            return (
              <ul key={i} className="m-0 flex list-none flex-col gap-1 p-0">
                {b.items.map((item, j) => (
                  <li key={j} className="grid grid-cols-[14px_1fr]">
                    <span className="text-t2">·</span>
                    <ItemBody text={item} cite={cite} />
                  </li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={i} className="m-0 flex list-none flex-col gap-1 p-0">
                {b.items.map((item, j) => (
                  <li key={j} className="grid grid-cols-[22px_1fr]">
                    <span className="num text-t2">{b.start + j}.</span>
                    <ItemBody text={item} cite={cite} />
                  </li>
                ))}
              </ol>
            );
        }
      })}
    </div>
  );
}
