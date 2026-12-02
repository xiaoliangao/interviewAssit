import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createContext, runInContext } from "node:vm";
import { test } from "node:test";
import { Window } from "happy-dom";

test("站点诊断保留控件结构，屏蔽联系人、消息、链接与动态属性", async () => {
    const [common, body] = await Promise.all(["common.inc", "site-outline.js"].map(name =>
        readFile(new URL(name, import.meta.url), "utf8")));
    const win = new Window();
    try {
        win.HTMLElement.prototype.getClientRects = function () {
            return (this.closest("[hidden]") ? [] : [this.getBoundingClientRect()]) as unknown as ReturnType<typeof this.getClientRects>;
        };
        win.document.body.innerHTML = `<div class="chat-box" role="dialog" aria-label="合成姓名">
            <a href="/secret">合成姓名</a><div id="secret" class="message-item secret">消息正文</div>
            <textarea placeholder="合成姓名">预填内容</textarea><img src="/secret"><button>发送</button>
            <button hidden>取消</button></div>`;
        const { document, HTMLInputElement, HTMLButtonElement, HTMLSelectElement, HTMLTextAreaElement, HTMLAnchorElement, NodeFilter } = win;
        const world = createContext({ document, HTMLInputElement, HTMLButtonElement, HTMLSelectElement, HTMLTextAreaElement, HTMLAnchorElement,
            NodeFilter, getComputedStyle: win.getComputedStyle.bind(win) });
        const result = runInContext("((input) => {" + common + "\n" + body + "\n})(null)", world);
        const json = JSON.stringify(result);
        assert.doesNotMatch(json, /合成姓名|消息正文|预填内容|secret|取消/);
        assert.match(json, /chat-box/);
        assert.match(json, /message-item/);
        assert.equal(result.buttons.join(""), "发送");
        assert.ok(result.outline.every((node: { depth: number }) => node.depth <= 8));
    } finally {
        await win.happyDOM.close();
    }
});
