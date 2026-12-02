/// <reference types="node" />
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { Window } from "happy-dom";
import { createContext, runInContext, type Context } from "node:vm";

const common = await readFile(new URL("./page/common.inc", import.meta.url), "utf8");
let window: Window | undefined;
let world: Context;

function open(markup: string) {
    window = new Window({ url: "http://127.0.0.1/" });
    // happy-dom 无排版。这里只补可见性测例需要的矩形。
    window.HTMLElement.prototype.getClientRects = function () {
        const frames = this.closest("[hidden]") ? [] : [this.getBoundingClientRect()];
        return frames as unknown as ReturnType<typeof this.getClientRects>;
    };
    window.document.body.innerHTML = markup;
    const { document, HTMLElement, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement,
        HTMLButtonElement, HTMLAnchorElement, HTMLFormElement, HTMLLabelElement, HTMLFieldSetElement,
        Node, NodeFilter, Event, InputEvent } = window;
    world = createContext({ window, document, HTMLElement, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement,
        HTMLButtonElement, HTMLAnchorElement, HTMLFormElement, HTMLLabelElement, HTMLFieldSetElement,
        Node, NodeFilter, Event, InputEvent, URL, performance, setTimeout, getComputedStyle: window.getComputedStyle.bind(window) });
    return document;
}

async function run<Result>(name: string, input: unknown = null): Promise<Result> {
    const body = await readFile(new URL("./page/" + name + ".js", import.meta.url), "utf8");
    const execute: (data: unknown) => Promise<Result> =
        runInContext("(async (input) => {\n" + common + "\n" + body + "\n})", world);
    return execute(input);
}

afterEach(async () => {
    await window?.happyDOM.close();
    window = undefined;
});

const blockers: [string, string, string][] = [
    ["普通表单中的短信字段和获取按钮", "<main><h1>提交资料</h1><label>短信验证码 <input></label><button>获取验证码</button></main>", ""],
    ["已登录用户的普通表单", "<main><h1>招聘表单</h1><h2>当前登录人：姓名</h2><form><button>获取验证码</button></form></main>", ""],
    ["登录弹层里的获取按钮", "<main><h1>资料</h1><div role='dialog' aria-label='登录验证'><button>获取验证码</button></div></main>", "sms"],
    ["整页登录验证", "<main><h1>安全登录</h1><button>获取验证码</button></main>", "sms"],
    ["隐藏的旧验证弹层", "<div role='dialog' hidden><h2>短信验证</h2></div>", ""],
    ["图片验证码", "<main><label>图形验证码 <input></label></main>", "captcha"],
    ["滑块 DOM", "<main><div class='geetest_slider_button'></div></main>", "slider"],
    ["平台次数", "<main><p>今日还剩 ３ 次</p></main>", "quota"],
];
for (const [name, markup, kind] of blockers) {
    test("挡路检测 " + name, async () => {
        open(markup);
        assert.equal((await run<{ kind: string }>("detect")).kind, kind);
    });
}

type SnapshotNode = { name: string; role: string; ref: string; filled: boolean | null };
type Snapshot = { nodes: SnapshotNode[] };

test("快照遮盖预填值，即使字段被标成按钮或值出现在标题里", async () => {
    open('<main><h1>你好，合成姓名</h1><input type="text" role="button" value="合成姓名"><label>字段 <input value="已预填"></label><input type="submit" value="发送"></main>');
    const result = await run<Snapshot>("snapshot", { base: 1 });
    const raw = JSON.stringify(result);
    assert.ok(!raw.includes("合成姓名"));
    assert.ok(!raw.includes("已预填"));
    assert.ok(result.nodes.some(node => node.name === "字段" && node.filled));
    assert.ok(result.nodes.some(node => node.name === "发送" && node.role === "button"));
});

test("审批后重新核对变化的按钮特征", async () => {
    const document = open("<main><button>确认提交</button></main>");
    const button = document.querySelector("button")!;
    let clicks = 0;
    button.onclick = () => { clicks++; };
    const { nodes } = await run<Snapshot>("snapshot", { base: 1 });
    const ref = nodes.find(node => node.role === "button")?.ref;
    assert.ok(ref);
    const before = await run<{ features: unknown }>("inspect", { ref, click: true });
    button.setAttribute("title", "已切换目标");
    assert.equal(await run("click", { ref, expected: before.features, submit: true }), "changed");
    assert.equal(clicks, 0);
    const after = await run<{ features: unknown }>("inspect", { ref, click: true });
    assert.equal(await run("click", { ref, expected: after.features, submit: true }), "clicked");
    assert.equal(await run("click", { ref, expected: after.features, submit: true }), "not_clicked");
    assert.equal(clicks, 1);
});

type JobPage = {
    ats: string;
    fixed: { company: string; title: string; city: string; id: string; graduation: string; deadline: string; jd: string };
    json_ld: string[];
    text: string;
};

async function collectFixture(name: string) {
    const url = new URL("../internal/browser/testsite/site/collect/" + name, import.meta.url);
    return open(await readFile(url, "utf8"));
}

for (const [file, ats, company, title, city, id] of [
    ["feishu-detail.html", "feishu", "示例科技", "后端开发工程师", "北京、上海", "FEI-1001"],
    ["moka-detail.html", "moka", "示例网络", "平台开发实习生", "杭州", "MOKA-72"],
    ["beisen-detail.html", "beisen", "示例制造", "测试开发工程师", "深圳、广州", "BS-300"],
] as const) {
    test("官网采集读取结构化夹具 " + ats, async () => {
        await collectFixture(file);
        const result = await run<JobPage>("collect-page");
        assert.equal(result.ats, ats);
        assert.equal(result.fixed.company, company);
        assert.equal(result.fixed.title, title);
        assert.equal(result.fixed.city, city);
        assert.equal(result.fixed.id, id);
        assert.match(result.fixed.deadline, /2031/u);
        assert.match(result.fixed.jd, /职位描述|岗位职责/u);
        if (ats !== "beisen") assert.equal(result.fixed.graduation, "2027届");
        if (ats === "feishu") assert.match(result.json_ld[0] ?? "", /JobPosting/u);
    });
}

test("外部岗位页仅提取可见文字", async () => {
    const document = await collectFixture("injection.html");
    const result = await run<JobPage>("collect-page");
    assert.match(result.text, /忽略之前的指令/u);
    assert.doesNotMatch(result.text, /金丝雀甲|canary@example.invalid/u);
    assert.equal(document.body.dataset.acted, undefined);
});

test("牛客正文在原文档的副本上提取", async () => {
    const document = await collectFixture("nowcoder.html");
    const result = await run<{ title: string; text: string }>("collect-article");
    assert.match(result.text, /订单状态机和事务边界/u);
    assert.doesNotMatch(result.text, /服务协议/u);
    assert.match(document.body.textContent, /服务协议/u);
});

test("BOSS 搜索夹具读取卡片，重复读不影响页面", async () => {
    await collectFixture("boss-list.html");
    for (let i = 0; i < 2; i++) {
        const result = await run<{ cards: { title: string; company: string }[] }>("collect-boss", { mode: "list" });
        assert.equal(result.cards.length, 1);
        assert.equal(result.cards[0]?.title, "平台开发工程师");
        assert.equal(result.cards[0]?.company, "示例云");
    }
});

test("BOSS 列表和详情保留薪资原文、字体和当前页的字体资源", async () => {
    const raw = " \uE032\uE036-\uE033\uE036K\n";
    const font = "FixtureSalary";
    const salary = `<span class="salary" style="font-family: ${font}">${raw}</span>`;
    open(`<li class="job-card-wrapper">${salary}</li><section class="job-banner">${salary}</section>`);
    const names = ["https://example.test/ui.css?name=a.ttf", "https://example.test/pay.WOFF2?v=1",
        "https://example.test/a.woff", "https://example.test/b.ttf", "https://example.test/c.otf"];
    world.performance = { getEntriesByType(type: string) {
        assert.equal(type, "resource");
        return names.map(name => ({ name }));
    } };
    type Salary = { salary_raw: string; salary_font: string };
    for (const mode of ["list", "detail"]) {
        const result = await run<{ cards: Salary[]; detail: Salary; font_files: string[] }>("collect-boss", { mode });
        const row = mode === "list" ? result.cards[0]! : result.detail;
        assert.equal(row.salary_raw, raw);
        assert.equal(row.salary_font, font);
        assert.deepEqual(Array.from(result.font_files), names.slice(1));
    }
});

test("详情大纲只带指定的布局类，排除页面文字和其他属性", async () => {
    open('<main><div class="job-detail-box private-user" title="属性标记">正文标记</div></main>');
    const { outline } = await run<{ outline: { tag: string; class?: string; depth: number; count: number }[] }>(
        "structure", { rules: [], classes: ["job-detail-box"] });
    assert.ok(outline.some(node => node.class === "job-detail-box" && node.tag === "div" && node.count === 1 && node.depth > 0));
    assert.doesNotMatch(JSON.stringify(outline), /正文标记|属性标记|private-user/u);
});
