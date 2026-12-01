const one = (nodes) => nodes.length === 1 ? nodes[0] : null;
const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
const roots = ["[data-boss-chat]", ".chat-conversation", ".chat-box"];
const chat = one(roots.map(selector => shown(document, selector)).find(nodes => nodes.length) ?? []);
const threadSelector = "[data-chat-thread], .chat-list [data-conversation-id]";
const identity = el => el?.getAttribute("data-thread-key") ?? el?.getAttribute("data-conversation-id") ?? "";
const thread = identity(chat);
const buttonText = el => normalize(labelOf(el, safeText(el) || (buttonInput(el) ? el.value : "")));
const button = (root, names) => one(shown(root, nativeButtons).filter(el => !disabled(el) && names.includes(buttonText(el))));
const signalKinds = ["resume_request", "interview_card", "contact_request", "auto_reply", "greeting_receipt"];
const signalSelectors = {
    resume_request: ".resume-request-card, [data-resume-request]",
    interview_card: ".interview-card, [data-interview-card]",
    contact_request: ".contact-request-card, [data-contact-request]",
    auto_reply: ".auto-reply, [data-auto-reply]",
    greeting_receipt: ".greeting-receipt, [data-greeting-receipt]",
};
const signalOf = row => {
    const declared = row.getAttribute("data-message-signal") || row.getAttribute("data-message-kind");
    if (signalKinds.includes(declared)) return declared;
    return signalKinds.find(kind => row.querySelector(signalSelectors[kind])) ?? "";
};
const messages = () => shown(chat, "[data-message-direction], .message-item").map(el => {
    const direction = el.getAttribute("data-message-direction") ||
        (el.matches(".is-self, .item-myself") ? "out" : el.matches(".item-friend, .is-other") ? "in" :
            el.matches(".message-system") ? "system" : "");
    const signal = signalOf(el);
    const content = el.querySelector("[data-message-body], .message-content, .text") ||
        (signal ? el.querySelector(signalSelectors[signal]) : null);
    const indicated = el.getAttribute("data-message-kind");
    const kind = signalKinds.includes(indicated) ? "other" : indicated ||
        (el.querySelector(".resume-card") ? "resume" : el.querySelector(".message-image") ? "image" : signal ? "other" : "text");
    return {id: el.getAttribute("data-message-id") ?? "", direction, kind,
        text: (content?.innerText ?? content?.textContent ?? "").trim(),
        time: Number(el.getAttribute("data-message-time") ?? 0) || 0};
});
const unread = row => {
    const badge = shown(row, "[data-unread-count], .unread-count, .badge, .unread-dot")[0];
    const number = (row.getAttribute("data-unread-count") ?? badge?.getAttribute("data-unread-count") ?? (badge ? safeText(badge) : "")).trim();
    if (/^\d+\+?$/.test(number)) return Math.min(999, parseInt(number, 10));
    return row.getAttribute("data-unread") === "true" || row.matches(".has-unread, .is-unread") || !!badge ? 1 : 0;
};
const messageSignals = () => {
    const result = Object.create(null);
    const rows = shown(chat, "[data-message-direction], .message-item");
    for (const el of rows) {
        const id = el.getAttribute("data-message-id");
        if (!id || Object.hasOwn(result, id)) continue;
        const kind = signalOf(el);
        const receipt = el.getAttribute("data-peer-read") === "true" ||
            shown(el, "[data-read-state], .read-status, .message-read, .read").some(node =>
                node.getAttribute("data-read-state") === "read" || /^(?:对方)?已读$/.test(safeText(node).trim()));
        if (!kind && !receipt) continue;
        result[id] = {};
        if (signalKinds.includes(kind))
            result[id].kind = kind;
        if (receipt) result[id].peer_read = true;
    }
    return result;
};
const restricted = () => {
    const notice = shown(document, "[role=alert], [role=alertdialog], [data-chat-notice], .chat-notice, .dialog-wrap h2, main h1")
        .map(safeText).join(" ");
    if (shown(document, "[class*='geetest_slider'], .nc-container, [class*='yidun_slider']").length) return "slider";
    if (shown(document, ".g-recaptcha, .h-captcha, .cf-turnstile, img[id*=captcha]").length) return "captcha";
    if (/安全校验|安全验证|访问受限|访问限制|访问过于频繁|操作过于频繁|异常流量|账户异常|账号异常|请完成验证|请进行验证|请求过于频繁|请求频繁|当前网络环境异常|人机验证|滑块|验证码/.test(notice))
        return /滑块/.test(notice) ? "slider" : "captcha";
    if (/还剩\s*[0-9０-９]+\s*次|今日(?:沟通(?:人数|次数)?|打招呼次数)?\s*已达(?:到)?上限/.test(notice)) return "quota";
    return "";
};
const block = restricted();
const result = (status, more = {}) => ({status, ...more});
if (block) return result("blocked", {block});
if (args.op === "threads") {
    const threads = shown(document, threadSelector).map(el => ({
        key: identity(el), url: (el.matches("a[href]") ? el.href : el.querySelector("a[href]")?.href) || window.location.href,
        job_key: el.getAttribute("data-job-key") ?? "", label: cut(safeText(el)),
        unread: unread(el), last_message_id: el.getAttribute("data-last-message-id") ?? ""
    })).filter(row => row.key);
    if (!threads.length && thread) threads.push({key: thread, url: window.location.href,
        job_key: chat.getAttribute("data-job-key") ?? "", label: ""});
    return result("ok", {threads});
}
if (args.op === "select") {
    if (thread === args.thread) return result("ok");
    const row = one(shown(document, threadSelector).filter(el => identity(el) === args.thread));
    if (!row || chat?.contains(row)) return result("wrong_thread");
    const link = row.matches("a[href]") ? row : one(shown(row, "a[href]"));
    if (link) {
        const url = new URL(link.href);
        const path = url.pathname;
        if (url.origin !== window.location.origin ||
            !(/^\/web\/geek\/chat(?:\/|$)/.test(path) ||
                (/^\/collect\/B-/.test(path) && ["127.0.0.1", "localhost"].includes(url.hostname))))
            return result("wrong_thread");
        link.click();
        return result("clicked");
    }
    if (row.matches("button[type=button][role=tab], [role=tab]:not(a)") && !disabled(row)) {
        row.click();
        return result("clicked");
    }
    return result("wrong_thread");
}
if (!chat || !thread) return result("missing");
if (thread !== args.thread) return result("wrong_thread");

const log = messages();
if (log.some(row => !["in", "out", "system"].includes(row.direction) ||
    !["text", "image", "resume", "other"].includes(row.kind) || (row.kind === "text" && !row.text) ||
    !Number.isSafeInteger(row.time))) return result("missing");
const imageLocked = () => shown(chat, "[data-image-lock], [role=alert], .chat-notice")
    .some(el => /(?:回复|回应).{0,20}(?:图片|照片)|(?:图片|照片).{0,20}(?:回复|回应)/.test(safeText(el)));
if (args.op === "read") return result("ok", {messages: log, message_signals: messageSignals(), image_locked: imageLocked(),
    job_key: chat.getAttribute("data-job-key") ?? ""});

function sameLog() {
    const prior = args.before;
    const current = messages();
    return identity(chat) === args.thread && Array.isArray(prior) && prior.length === current.length &&
        current.every((row, i) => row.id === prior[i].id && row.direction === prior[i].direction &&
            row.kind === prior[i].kind && row.text === prior[i].text && row.time === prior[i].time);
}
if (!sameLog()) return result("changed");
if (args.kind === "text") {
    const editor = one(shown(chat, "textarea, [contenteditable=true]").filter(el =>
        !disabled(el) && !el.readOnly && !el.closest("[data-chat-attachment]")));
    if (!editor) return result("missing");
    const value = editor instanceof HTMLTextAreaElement ? editor.value : editor.textContent;
    if (value.trim() && value !== args.text) return result("occupied");
    if (value !== args.text) {
        if (editor instanceof HTMLTextAreaElement) {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(editor, args.text);
        } else {
            editor.textContent = args.text;
        }
        editor.dispatchEvent(new InputEvent("input", {bubbles: true, data: args.text, inputType: "insertText"}));
    }
    if (!sameLog()) {
        if (!value && (editor instanceof HTMLTextAreaElement ? editor.value : editor.textContent) === args.text) {
            if (editor instanceof HTMLTextAreaElement) editor.value = "";
            else editor.textContent = "";
            editor.dispatchEvent(new InputEvent("input", {bubbles: true, inputType: "deleteContentBackward"}));
        }
        return result("changed");
    }
    if (args.op === "stage") return result("ok");
    if (args.op !== "send") return result("missing");
    const send = one(shown(chat, nativeButtons).filter(el => !disabled(el) && !el.closest("[data-chat-attachment]") &&
        ["发送", "发送消息"].includes(buttonText(el))));
    if (!send || (editor instanceof HTMLTextAreaElement ? editor.value : editor.textContent) !== args.text)
        return result("not_clicked");
    if (!sameLog()) return result("changed");
    const blocker = restricted();
    if (blocker) return result("blocked", {block: blocker});
    send.click();
    return result("clicked");
}

if (args.kind === "image" && imageLocked()) return result("image_locked");
const panels = [...chat.querySelectorAll("[data-chat-attachment]")].filter(el =>
    el.getAttribute("data-chat-attachment") === args.kind);
const panel = one(panels);
if (!panel) return result("missing");
if (args.op === "open_attachment" && !visible(panel)) {
    const names = args.kind === "resume" ? ["发简历", "发送简历"] : ["发图片", "发送图片", "图片"];
    const opener = button(chat, names);
    // 只有明确关联到待打开面板的页面按钮，才可用于准备附件。
    if (!opener || !panel.id || opener.getAttribute("aria-controls") !== panel.id ||
        opener.getAttribute("type") !== "button") return result("not_clicked");
    opener.click();
}
if (args.op === "open_attachment") return result("ok");
if (!visible(panel)) return result("missing");
const mode = panel.getAttribute("data-attachment-mode");
if (!["direct", "account"].includes(mode)) return result("missing");
if (args.op === "upload_attachment") {
    const file = one([...panel.querySelectorAll("input[type=file]")].filter(el => !disabled(el)));
    if (!file || file.files.length || !sameLog()) return result("not_clicked");
    const existing = [...panel.querySelectorAll("[data-attachment-id]")].map(el => el.getAttribute("data-attachment-id"));
    const bytes = Uint8Array.from(atob(args.file), ch => ch.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], args.name, {type: args.kind === "resume" ? "application/pdf" : "image/png"}));
    file.files = transfer.files;
    if (file.files.length !== 1 || file.files[0].name !== args.name || file.files[0].size !== bytes.length)
        return result("not_clicked");
    file.dispatchEvent(new Event("input", {bubbles: true}));
    file.dispatchEvent(new Event("change", {bubbles: true}));
    return result("ok", {existing});
}
if (args.op !== "finish_attachment") return result("missing");
if (mode === "account") {
    const choice = one(shown(panel, "button[data-attachment-id][data-file-name]").filter(el => !disabled(el) &&
        el.getAttribute("data-file-name") === args.name && el.getAttribute("data-upload-state") === "ready" &&
        !args.existing.includes(el.getAttribute("data-attachment-id"))));
    if (!choice) return result("not_clicked");
    if (choice.getAttribute("aria-pressed") !== "true") choice.click();
    if (choice.getAttribute("aria-pressed") !== "true") return result("not_clicked");
} else {
    const field = one([...panel.querySelectorAll("input[type=file]")]);
    if (field?.files.length !== 1 || field.files[0].name !== args.name || field.files[0].size !== args.size)
        return result("not_clicked");
}
const blocker = restricted();
if (blocker) return result("blocked", {block: blocker});
const send = button(panel, ["发送", "确认发送"]);
if (!sameLog()) return result("changed");
if (!send) return result("not_clicked");
if (!args.click) return result("ok");
send.click();
return result("clicked");
