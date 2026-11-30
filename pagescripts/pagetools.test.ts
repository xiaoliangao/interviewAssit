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
    world = createContext({ document, HTMLElement, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement,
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
