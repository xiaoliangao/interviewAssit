import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { Window } from "happy-dom";

const [common, body, fixture] = await Promise.all([
    readFile(new URL("./common.inc", import.meta.url), "utf8"),
    readFile(new URL("./boss-chat.js", import.meta.url), "utf8"),
    readFile(new URL("../../internal/browser/testsite/site/collect/B-chat.html", import.meta.url), "utf8"),
]);

async function withChat(mode: string, check: (run: (input: object) => Promise<any>, window: Window) => Promise<void>) {
    const window = new Window({ url: "http://127.0.0.1/collect/B-chat.html?case=" + mode });
    const { document, HTMLTextAreaElement, HTMLInputElement, HTMLElement, NodeFilter, Event, InputEvent, File, DataTransfer } = window;
    window.HTMLElement.prototype.getClientRects = function () {
        return (this.closest("[hidden]") ? [] : [this.getBoundingClientRect()]) as unknown as ReturnType<typeof this.getClientRects>;
    };
    document.write(fixture.replace(/<script>[\s\S]*<\/script>/, ""));
    const context = createContext({
        window, document, location: window.location, URLSearchParams, HTMLTextAreaElement, HTMLInputElement,
        HTMLElement, NodeFilter, Event, InputEvent, File, DataTransfer, atob, getComputedStyle: window.getComputedStyle.bind(window),
    });
    runInContext(fixture.match(/<script>([\s\S]*)<\/script>/)![1]!, context);
    const execute = runInContext("(async input => {\n" + common + "\n" + body + "\n})", context);
    try {
        await check((input) => execute({ thread: "fixture-thread", ...input }), window);
    } finally {
        await window.happyDOM.close();
    }
}

const text = "您好，期待进一步交流。";
for (const [mode, expected] of [["normal", 1], ["zero", 0], ["two", 2]] as const) {
    test("BOSS 招呼回读 " + mode, async () => {
        await withChat(mode, async (run) => {
            const { messages: before } = await run({ op: "read" });
            assert.equal((await run({ op: "send", kind: "text", text, before })).status, "clicked");
            const { messages } = await run({ op: "read" });
            assert.equal(messages.filter((row: { direction: string }) => row.direction === "out").length, expected);
            if (expected) assert.equal(messages[0].text, text);
        });
    });
}

test("BOSS 拒绝旧会话基线，写入触发的新消息也挡住发送", async () => {
    await withChat("late_reply", async (run, window) => {
        const { messages: before } = await run({ op: "read" });
        assert.equal((await run({ op: "send", kind: "text", text, before })).status, "changed");
        assert.equal((await run({ op: "stage", kind: "text", text, before })).status, "changed");
        const { messages } = await run({ op: "read" });
        assert.equal(messages.length, 1);
        assert.equal(messages[0].direction, "in");
        assert.equal(window.document.querySelector("textarea")!.value, "");
    });
});

test("BOSS 级别 1 只填消息，次数提示和回复前图片拦截", async () => {
    await withChat("locked", async (run, window) => {
        const info = await run({ op: "read" });
        assert.equal(info.image_locked, true);
        assert.equal((await run({ op: "open_attachment", kind: "image", before: info.messages })).status, "image_locked");
        assert.equal((await run({ op: "stage", kind: "text", text, before: info.messages })).status, "ok");
        assert.equal(window.document.querySelector("textarea")!.value, text);
        assert.equal((await run({ op: "read" })).messages.length, 0);
    });
    for (const mode of ["quota", "limit"]) {
        await withChat(mode, async (run) => assert.equal((await run({ op: "read" })).block, "quota"));
    }
});

for (const mode of ["normal", "account"]) {
    test("BOSS 简历只选择新上传的附件 " + mode, async () => {
        await withChat(mode, async (run) => {
            const { messages: before } = await run({ op: "read" });
            const content = { kind: "resume", before, name: "定制简历-7.pdf", size: 5 };
            assert.equal((await run({ ...content, op: "open_attachment" })).status, "ok");
            const uploaded = await run({ ...content, op: "upload_attachment", file: btoa("%PDF-") });
            assert.equal(uploaded.status, "ok");
            const finish = { ...content, op: "finish_attachment", existing: uploaded.existing };
            assert.equal((await run(finish)).status, "ok");
            assert.equal((await run({ op: "read" })).messages.length, 0);
            assert.equal((await run({ ...finish, click: true })).status, "clicked");
            const { messages } = await run({ op: "read" });
            assert.equal(messages.length, 1);
            assert.equal(messages[0].kind, "resume");
            assert.equal(messages[0].text, content.name);
        });
    });
}

test("BOSS 聊天读取未读会话、招聘卡片和我发出消息的已读状态", async () => {
    const inbound = await readFile(new URL("../../internal/browser/testsite/site/collect/B-inbound.html", import.meta.url), "utf8");
    await withChat("normal", async (run, window) => {
        window.document.body.innerHTML = inbound.match(/<main>[\s\S]*<\/main>/)![0]!;
        const { threads } = await run({ op: "threads" });
        assert.equal(threads[0].unread, 5);
        assert.equal(threads[0].last_message_id, "m6");

        const { status, messages, message_signals } = await run({ op: "read" });
        assert.equal(status, "ok");
        assert.equal(messages.length, 6);
        assert.equal(messages[0].direction, "out");
        assert.equal(messages[1].text, "招聘方请求简历");
        assert.deepEqual(JSON.parse(JSON.stringify(message_signals)), {
            m1: { peer_read: true },
            m2: { kind: "resume_request" },
            m3: { kind: "interview_card" },
            m4: { kind: "contact_request" },
            m5: { kind: "auto_reply" },
            m6: { kind: "greeting_receipt" },
        });
    });
});
