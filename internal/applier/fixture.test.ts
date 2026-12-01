import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { test } from "bun:test";
import { Window } from "happy-dom";

const common = readFileSync(new URL("../../pagescripts/page/common.inc", import.meta.url), "utf8");
const form = readFileSync(new URL("../browser/testsite/site/A-form.html", import.meta.url), "utf8");

type VisibleNode = { role: string; name: string; ref: string; accept?: string; required: boolean };
type Snapshot = { nodes: VisibleNode[]; step: { current: number } };

function fixture(changed: boolean) {
    const address = "https://example.invalid/A-form.html" + (changed ? "?changed=1" : "");
    const window = new Window({
        url: address,
        settings: { disableIframePageLoading: true, disableJavaScriptEvaluation: true },
    });
    const { document } = window;
    window.HTMLElement.prototype.getClientRects = function () {
        return this.closest("[hidden]") ? [] : [this.getBoundingClientRect()] as never;
    };
    document.body.innerHTML = form;
    if (changed) {
        const upload = document.querySelector("[aria-controls=resume]")!;
        upload.removeAttribute("aria-controls");
        upload.append(document.querySelector("#resume")!);
    }
    const context = createContext({
        window, document, location: window.location, URL, URLSearchParams,
        HTMLAnchorElement: window.HTMLAnchorElement, HTMLButtonElement: window.HTMLButtonElement,
        HTMLInputElement: window.HTMLInputElement, HTMLLabelElement: window.HTMLLabelElement,
        HTMLFieldSetElement: window.HTMLFieldSetElement, HTMLFormElement: window.HTMLFormElement,
        HTMLSelectElement: window.HTMLSelectElement, HTMLTextAreaElement: window.HTMLTextAreaElement,
        DataTransfer: window.DataTransfer, File: window.File, atob, performance,
        NodeFilter: window.NodeFilter, setTimeout, clearTimeout, Event: window.Event,
        getComputedStyle: window.getComputedStyle.bind(window),
    });
    runInContext(document.querySelector("script")!.textContent!, context);
    function run<Result>(name: string, input: unknown, selectedWindow: unknown = window): Promise<Result> {
        const code = readFileSync(new URL("../../pagescripts/page/" + name + ".js", import.meta.url), "utf8");
        const execute: (input: unknown, window: unknown) => Promise<Result> =
            runInContext("(async (input, window) => {\n" + common + "\n" + code + "\n})", context);
        return execute(input, selectedWindow);
    }
    return { document, run, window };
}

for (const changed of [false, true]) {
    test((changed ? "改版" : "原版") + "网申夹具保留上传控件并跳过隐藏子框架", async () => {
        const { document, run, window } = fixture(changed);
        try {
            const parent = { top: null as unknown };
            parent.top = parent;
            const frame = {
                top: parent, parent,
                frameElement: document.querySelector("iframe"),
            };
            const first = await run<Snapshot>("snapshot", { base: 1 });
            assert.equal(first.step.current, 1);
            assert.ok(first.nodes.some(node => node.name === (changed ? "候选人全名" : "姓名")));
            const upload = first.nodes.find(node => node.role === "file" && node.name === "上传简历 PDF");
            assert.ok(upload, "可见的自定义上传分组应产生文件控件");
            assert.equal(upload.accept, "application/pdf");
            assert.equal(upload.required, true);
            assert.equal(document.querySelector("[data-dropzone]"), null);
            assert.equal(await run("upload", { ref: upload.ref, base64: btoa("%PDF-test"), name: "resume.pdf" }), "uploaded");
            const main = document.querySelector("main")!;
            for (let i = 0; main.dataset.parseComplete !== "1" && i < 20; i++) {
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            assert.equal(main.dataset.uploaded, "1");
            assert.equal(await run("apply-submission", { file: upload.ref }), true);
            assert.equal(main.dataset.parseComplete, "1");
            assert.equal(document.querySelector<HTMLInputElement>("#full-name")!.value, "解析待覆盖");

            const checkFrame = async () => (await run<{ frame_visible: boolean }>("apply-link", { frame: true }, frame)).frame_visible;
            const advance = async (snapshot: Snapshot) => {
                const ref = snapshot.nodes.find(node => node.role === "button" && node.name === "下一步")!.ref;
                const inspected = await run<{ features: unknown }>("inspect", { ref, click: true });
                assert.equal(await run("click", { ref, expected: inspected.features, submit: false }), "clicked");
            };
            assert.equal(await checkFrame(), false);
            await advance(first);
            assert.equal(await checkFrame(), true);
            const second = await run<Snapshot>("snapshot", { base: 301 });
            assert.equal(second.step.current, 2);
            await advance(second);
            assert.equal(await checkFrame(), false);
            const final = await run<Snapshot>("snapshot", { base: 601 });
            assert.equal(final.step.current, 3);
            assert.equal(main.dataset.submitted, "0");
        } finally {
            await window.happyDOM.close();
        }
    });
}

test("手动提交只记录改过的字段编号", async () => {
    const { document, run, window } = fixture(false);
    try {
        document.body.innerHTML = '<form><label>姓名 <input></label><button type="submit">提交申请</button></form>';
        const field = document.querySelector("input")!;
        const button = document.querySelector("button")!;
        field.value = "金丝雀甲";
        const snapshot = await run<Snapshot>("snapshot", { base: 1 });
        const ref = snapshot.nodes.find(node => node.role === "textbox")!.ref;
        const token = "0".repeat(32);
        assert.equal(await run("apply-submission", { token, ref, index: 1 }), true);
        field.value = "金丝雀乙";
        document.querySelector("form")!.addEventListener("submit", event => event.preventDefault());
        button.click();
        assert.equal(await run("apply-submission", { token, changed: 1 }), false);
        const trusted = new window.Event("click", { bubbles: true });
        Object.defineProperty(trusted, "isTrusted", { value: true });
        button.dispatchEvent(trusted);
        assert.equal(await run("apply-submission", { token, changed: 1 }), true);
        const stored = window.sessionStorage.getItem("__cv_apply_" + token);
        assert.ok(stored?.includes('"1":true'));
        assert.ok(!stored?.includes("金丝雀"));
    } finally {
        await window.happyDOM.close();
    }
});
