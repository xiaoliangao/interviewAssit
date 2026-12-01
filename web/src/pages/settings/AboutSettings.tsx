// 设置 · 关于（APP-37）：简历模板版式参照的仓库和许可、定制简历做法说明的来源。链接用系统浏览器打开。
import { ArrowUpRight } from "lucide-react";
import { Title } from "@/components/layout";
import { Section } from "@/components/section";
import { Web } from "@/mygo";

const templates = [
  { key: "tpl.twocol", name: "双栏", repo: "dyweb/Deedy-Resume-for-Chinese", license: "Apache-2.0" },
  { key: "tpl.modern", name: "现代", repo: "geekplux/cv_resume", license: "MIT" },
  { key: "tpl.classic", name: "经典", repo: "hijiangtao/resume", license: "MIT" },
  { key: "tpl.timeline", name: "时序", repo: "liweitianux/resume", license: "LPPL 1.3c" },
];

function Repo({ k, repo, license, name }: { k: string; repo: string; license: string; name: string }) {
  return (
    <button
      type="button"
      onClick={() => void Web.openOfficialPage(k)}
      className="-mx-2 grid h-9 grid-cols-[56px_1fr_auto] items-center gap-3 rounded-lg px-2 text-left outline-none transition-colors duration-120 ease-ui hover:bg-hover focus-visible:outline-2 focus-visible:outline-t1"
    >
      <span className="text-t2">{name}</span>
      <span className="flex min-w-0 items-center gap-1 font-mono text-[13px]">
        <span className="truncate">{repo}</span>
        <ArrowUpRight className="size-3.5 flex-none text-t2" />
      </span>
      <span className="text-t2">{license}</span>
    </button>
  );
}

export function AboutSettings() {
  return (
    <div>
      <Title>关于</Title>
      <Section title="简历模板" aside="仅参照版式重写，未复制原版代码">
        <div className="mt-3 flex flex-col gap-1">
          {templates.map((t) => (
            <Repo key={t.key} k={t.key} repo={t.repo} license={t.license} name={t.name} />
          ))}
        </div>
      </Section>
      <Section title="定制简历做法说明">
        <div className="mt-3 flex flex-col gap-1">
          <Repo k="skill.resume" name="改编自" repo="korey2028-prog/resume-claim-guard" license="MIT" />
        </div>
      </Section>
    </div>
  );
}
