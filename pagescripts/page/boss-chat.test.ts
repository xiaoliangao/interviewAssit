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
        window, document, location: window.location, TextEncoder, URLSearchParams, HTMLTextAreaElement, HTMLInputElement,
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

const job = { job_key: "fixture-job", company: "示例云", title: "平台开发工程师", greeting: true };
for (const [mode, expected] of [["reply", true], ["waiting", false], ["system", false], ["unknown", undefined]] as const) {
    test("核对岗位回复 " + mode, async () => {
        await withChat("tracked_" + mode, async (run) => {
            const request = {op:"reply_read", ...job, text};
            const result = await run(request);
            assert.equal(result.status, expected === undefined ? "unrecognized" : "ok");
            assert.equal(result.replied, expected);
            assert.equal((await run({...request, thread:"other"})).status,"wrong_thread");
            assert.equal((await run({...request, title:"其他岗位"})).status,"wrong_thread");
        });
    });
}

test("同页切换联系人后重新核对右侧岗位和线程", async () => {
    await withChat("tracked_waiting", async (run, window) => {
        const {document} = window;
        const next = document.createElement("li");
        next.setAttribute("data-chat-thread","");
        next.setAttribute("data-thread-key","next");
        next.innerHTML = "<span>示例云</span><p>只有列表预览</p>";
        document.querySelector("nav")!.append(next);
        const req = {...job, thread:"next", text};
        assert.equal((await run({...req, op:"reply_read"})).status,"wrong_thread");
        next.onclick = () => {
            document.querySelector("[data-boss-chat]")!.setAttribute("data-thread-key","next");
            document.getElementById("reply")!.dispatchEvent(new window.MouseEvent("click", {bubbles:true}));
        };
        const selected = await run({...req, op:"reply_select"});
        assert.equal(selected.status,"clicked");
        assert.equal(selected.chat_url,undefined);
        assert.equal((await run({...req, op:"reply_read"})).replied,true);
    });
});

test("岗位沟通只接受当前岗位的按钮，一次点击后识别平台代发或额度提示", async () => {
    const html = await readFile(new URL("../../internal/browser/testsite/site/collect/job_detail/alpha100.html", import.meta.url), "utf8");
    for (const mode of ["automatic", "limit", "chat", "popup"]) {
        await withChat("normal", async (run, window) => {
            const {document} = window;
            const location = {href:"http://127.0.0.1/job_detail/alpha100.html", search:"?case=" + mode};
            document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
            runInContext(html.match(/<script>([\s\S]*)<\/script>/)![1]!, createContext({ document, location, URLSearchParams }));
            window.happyDOM.setURL(location.href);
            const enter = { op:"enter_job", address:window.location.href };
            const button = document.querySelector("[data-action=chat]")!;
            button.textContent = "继续沟通";
            assert.equal((await run(enter)).status,"ok");
            button.textContent = "立即沟通";
            assert.equal((await run(enter)).status,"clicked");
            if (mode === "chat") assert.equal(location.href, "/collect/B-chat.html?job=alpha100");
            else if (mode === "popup") {
                const request = {address: window.location.href, ...job};
                assert.equal((await run({...request, op:"destination"})).status, "close_popup");
                assert.equal((await run({...request, op:"close_popup"})).status, "clicked");
                assert.equal(document.querySelector("textarea")!.value, "");
                assert.equal((await run({...request, op:"destination"})).status, "continue_job");
                assert.equal((await run({...request, op:"continue_job"})).status, "clicked");
                assert.equal(location.href, "/collect/B-chat-pane.html");
            } else {
                const destination = await run({op:"destination",address:window.location.href,...job});
                if (mode === "automatic") {
                    assert.equal(destination.status,"automatic");
                    assert.equal((await run(enter)).status,"prior_messages");
                } else assert.equal(destination.block,"quota");
            }
        });
    }
});

test("从岗位进入聊天后核对公司、历史、编辑器回读和精确的发送按钮", async () => {
    for (const mode of ["normal","wrong","prior","readback","button"]) {
        await withChat(mode, async (run,window) => {
            const {document}=window;
            const dest={op:"destination",address:window.location.href,...job};
            if (mode==="prior") document.querySelector("#send-text")!.dispatchEvent(new window.Event("click"));
            const result=await run(dest);
            if (mode==="wrong" || mode==="prior") {
                assert.equal(result.status,mode === "prior" ? "prior_messages" : "wrong_thread");
                assert.equal((await run({...job,op:"send",text,kind:"text",before:[]})).status==="clicked",false);
                assert.equal(document.querySelector("textarea")!.value,"");
                return;
            }
            assert.equal(result.threads[0].key,"fixture-thread");
            const before=(await run({op:"read"})).messages;
            const content={...job,text,kind:"text",before};
            if (mode==="readback") {
                const editor = document.querySelector("textarea")!;
                editor.addEventListener("input", () => { editor.value = ""; });
                assert.equal((await run({...content,op:"stage"})).status,"not_clicked");
            } else if (mode==="button") {
                document.querySelector("#send-text")!.textContent="发送消息";
                assert.equal((await run({...content,op:"send"})).status,"unrecognized");
            } else {
                assert.equal((await run({...content,op:"stage"})).status,"ok");
                assert.equal(document.querySelector("textarea")!.value,text);
                assert.equal((await run({...content,op:"send"})).status,"clicked");
                assert.equal((await run({op:"read"})).messages[0].text,text);
            }
        });
    }
});

test("完整聊天页只允许给岗位匹配、无双方消息的会话写首次招呼", async () => {
    const html = await readFile(new URL("../../internal/browser/testsite/site/collect/B-chat-pane.html", import.meta.url), "utf8");
    for (const mode of ["stage", "plainHistory", "wrongCompany", "wrongTitle", "received", "sent", "twoButtons", "unknownRow", "staleHeader"]) {
        await withChat("normal", async (run, window) => {
            window.happyDOM.setURL("https://www.zhipin.com/web/geek/chat");
            const doc = window.document;
            doc.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1]!;
            runInContext(html.match(/<script>([\s\S]*)<\/script>/)![1]!, createContext({document: doc}));
            const currentJob = {...job, job_key: "alpha100"};
            const editor = doc.querySelector("[contenteditable]")!;
            const history = doc.querySelector(".message-list")!;
            const button = doc.querySelector(".btn-send")!;
            let clicks = 0;
            button.addEventListener("click", () => { clicks++; });
            if (mode === "plainHistory") history.removeAttribute("class");
            if (mode === "wrongCompany") doc.querySelector(".company")!.textContent = "另一家公司";
            if (mode === "wrongTitle") doc.querySelector(".position")!.textContent = "另一个岗位";
            if (mode === "received" || mode === "sent")
                history.innerHTML = '<div class="message-item ' + (mode === "sent" ? 'item-myself' : 'item-friend') + '"><p class="text">已有消息</p></div>';
            if (mode === "unknownRow") history.innerHTML = "<div>尚未识别的内容</div>";
            if (mode === "twoButtons") button.after(button.cloneNode(true));
            const dest = await run({...currentJob, op:"destination", address:window.location.href});
            if (["stage", "plainHistory", "staleHeader"].includes(mode)) {
                assert.equal(dest.status, "ok");
                const thread = dest.threads[0].key;
                const before = (await run({op:"read", thread})).messages;
                if (mode === "staleHeader") doc.querySelector("header span")!.textContent = "另一位招聘方";
                const input = {...currentJob, kind:"text", text, before, thread};
                assert.equal((await run({...input, op:"stage"})).status, mode === "staleHeader" ? "wrong_thread" : "ok");
                assert.equal(clicks, 0);
                if (mode !== "staleHeader") {
                    assert.equal(editor.textContent, text);
                    editor.removeAttribute("data-placeholder");
                    assert.equal((await run({op:"read", thread})).status, "ok");
                    assert.equal((await run({...input, op:"send"})).status, "clicked");
                    assert.equal(clicks, 1);
                    const receipt = (await run({op:"read", thread})).messages;
                    assert.equal(receipt.length, 1);
                    assert.equal(receipt[0].direction, "out");
                    assert.equal(receipt[0].text, text);
                } else assert.equal(editor.textContent, "");
            } else {
                assert.equal(dest.status, ({wrongCompany:"wrong_thread", wrongTitle:"wrong_thread", received:"prior_messages",
                    sent:"prior_messages", twoButtons:"missing", unknownRow:"unrecognized"})[mode]);
                assert.notEqual((await run({...currentJob, op:"stage", kind:"text", text, before:[]})).status, "ok");
                assert.equal(editor.textContent, "");
                assert.equal(clicks, 0);
            }
        });
    }
});

test("岗位入口取主横幅内唯一候选，区分空浮层、遮挡和两个入口", async () => {
    await withChat("normal", async (run, window) => {
        const doc = window.document;
        window.happyDOM.setURL("http://127.0.0.1/job_detail/alpha100.html");
        doc.body.innerHTML = `<header class="job-banner"><div class="job-op"><div class="btn-container">
            <a class="btn"><span>继续沟通</span></a></div></div></header>
            <div class="job-op"><button>继续沟通</button></div><div class="dialog-wrap"></div>`;
        const address = window.location.href;
        assert.equal((await run({op:"destination", address})).status, "continue_job");
        const entry = doc.querySelector("a")!;
        entry.getBoundingClientRect = () => ({left:2, top:2, width:10, height:10}) as ReturnType<typeof entry.getBoundingClientRect>;
        Object.defineProperty(doc, "elementFromPoint", {configurable:true, value:() => doc.querySelector(".dialog-wrap")});
        let result = await run({op:"destination", address});
        assert.equal(result.reason, "岗位入口被遮挡");
        assert.equal(result.candidates, 1);
        entry.after(entry.cloneNode(true));
        result = await run({op:"enter_job", address});
        assert.equal(result.status, "unrecognized");
        assert.equal(result.reason, "岗位头部沟通入口");
        assert.equal(result.candidates, 2);
    });
});
