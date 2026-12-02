const one = (nodes) => nodes.length === 1 ? nodes[0] : null;
const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
const roots = ["[data-boss-chat]", ".chat-conversation", ".chat-box"];
let chat = one(roots.map(selector => shown(document, selector)).find(nodes => nodes.length) ?? []);
const threadSelector = "[data-chat-thread], .chat-list [data-conversation-id]";
const identity = el => el?.getAttribute("data-thread-key") ?? el?.getAttribute("data-conversation-id") ?? "";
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
const messages = () => shown(history || chat, messageRows).map(el => {
    const direction = el.getAttribute("data-message-direction") ||
        (el.matches(".is-self, .item-myself, .message-self") ? "out" : el.matches(".item-friend, .is-other") ? "in" :
            el.matches(".message-system") ? "system" : "");
    const signal = signalOf(el);
    const content = el.querySelector("[data-message-body], .message-content, .text, .text-content") ||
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
const notices = "[role=alert], [role=alertdialog], [data-chat-notice], .chat-notice, .dialog-wrap, .dialog-container, .toast, .toast-content";
const messageRows = "[data-message-direction], .message-item, .item-myself, .item-friend";
const autoGreeting = () => shown(document, notices).some(el => !el.closest(messageRows) &&
    /^(?:(?:已向|已给)\s*(?:BOSS|招聘者|招聘方)\s*发送(?:了)?(?:一条)?(?:消息|招呼语)|已成功发送招呼语)(?:$|[。！!，,\s])/i.test(safeText(el)));
const restricted = () => {
    if (shown(document, ".login-dialog, .login-register, [data-login-dialog]").length) return "login";
    const notice = shown(document, notices + ", main h1")
        .map(safeText).join(" ");
    if (shown(document, "[class*='geetest_slider'], .nc-container, [class*='yidun_slider']").length) return "slider";
    if (shown(document, ".g-recaptcha, .h-captcha, .cf-turnstile, img[id*=captcha]").length) return "captcha";
    if (/安全校验|安全验证|访问受限|访问限制|访问过于频繁|操作过于频繁|异常流量|账户异常|账号异常|请完成验证|请进行验证|请求过于频繁|请求频繁|当前网络环境异常|人机验证|滑块|验证码/.test(notice))
        return /滑块/.test(notice) ? "slider" : "captcha";
    if (/还剩\s*[0-9０-９]+\s*次|(?:今天|今日).{0,12}(?:[已达]{1,2}到?上限|次数.{0,4}用完)/.test(notice)) return "quota";
    return "";
};
const block = restricted();
const result = (status, more = {}) => ({status, ...more});
if (block) return result("blocked", {block});
// 只在岗位头部选择入口。正文、推荐岗位和页内聊天框都不参与。
const actionSelector = "button, a, [role=button], .btn, .btn-send, .send-btn, .send-button, .send-message-btn";
const popupSelector = "dialog, [role=dialog], [aria-modal=true], .dialog-container, .dialog-wrap, .chat-dialog";
const immediate = ["立即沟通", "立即开聊", "开始沟通", "打招呼"];
const excluded = popupSelector + ", .recommend-job, .job-recommend, [data-recommended-job], .job-sec-text";
const actionText = el => trim(el.innerText ?? safeText(el)) || el.getAttribute("aria-label") || "";
function jobActions(names) {
    const containers = shown(document, ".job-banner .job-op .btn-container").filter(el => !el.closest(excluded));
    if (containers.length) {
        const matches = [];
        for (const scope of containers) {
            for (const el of [scope, ...shown(scope, "*")]) {
                if (!names.includes(actionText(el))) continue;
                // 一个真实按钮可能包着多个标签，命中叶子文字后归到它的可点击父元素。
                if ([...el.children].some(child => visible(child) && names.includes(actionText(child)))) continue;
                const control = el.closest("button, a, [role=button], .btn-startchat, .btn");
                const target = control && scope.contains(control) ? control : el;
                if (!disabled(target) && !target.closest(excluded)) matches.push(target);
            }
        }
        return [...new Set(matches)];
    }
    return shown(document, actionSelector).filter(el =>
        (el.closest(".job-banner, .job-op, .job-detail-info, .job-detail-header") ||
            (actionText(el) !== "继续沟通" && el.closest(".job-detail, .job-detail-box"))) &&
        !el.closest(excluded) && !disabled(el) && names.includes(actionText(el)));
}
function obscured(entry) {
    if (!entry || typeof document.elementFromPoint !== "function") return false;
    const r = entry.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (!r.width || !r.height || x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    return !!hit && !entry.contains(hit) && !hit.contains(entry);
}
function detailPopup(entry) {
    const editors = shown(document, "textarea, input, [contenteditable]").filter(el =>
        ["placeholder", "data-placeholder", "aria-label"].some(attr => el.getAttribute(attr) === "请简短描述您的问题"));
    if (!editors.length) {
        const overlays = shown(document, popupSelector).filter(el =>
            el.matches("dialog[open], [aria-modal=true]") || (el.matches("[role=dialog]") &&
            (safeText(el) || shown(el, "input, button, textarea, [contenteditable]").length)));
        if (overlays.length) return {unknown: true, count: overlays.length};
        return obscured(entry) ? {covered: true} : null;
    }
    if (editors.length !== 1) return {unknown: true, count: editors.length};
    for (let box = editors[0].parentElement; box && box !== document.body; box = box.parentElement) {
        if (entry && box.contains(entry)) break;
        const sends = shown(box, actionSelector).filter(el => safeText(el) === "发送");
        if (sends.length !== 1) continue;
        const close = shown(box, "button, a, [role=button], i, span, [aria-label], [title], [class*=close]").filter(el =>
            !disabled(el) && (["关闭", "×", "✕", "✖"].includes(safeText(el)) ||
            ["aria-label", "title"].some(attr => el.getAttribute(attr) === "关闭") ||
            el.matches(".close, .dialog-close, .icon-close, .icon-close-small, .chat-close")));
        if (close.length) {
            const controls = [...new Set(close.map(el => el.closest("button, a, [role=button]") || el))];
            return {close: one(controls), count: controls.length};
        }
        if (box.matches(popupSelector)) return {escape: editors[0]};
    }
    return {unknown: true, count: 0};
}
const jobPage = /\/job_detail\/[^/]+\.html$/.test(window.location.pathname);
const chatPage = /^\/web\/geek\/chat(?:\/|$)/.test(window.location.pathname) ||
    (["localhost", "127.0.0.1"].includes(window.location.hostname) && /^\/collect\/B-/.test(window.location.pathname));
if (["enter_job", "destination", "close_popup", "continue_job"].includes(args.op) && args.address !== window.location.href)
    return result("wrong_thread");
if (args.op === "destination" && autoGreeting()) return result("automatic");
if (args.op === "enter_job") {
    if (!jobPage) return result("unrecognized");
    if (autoGreeting()) return result("prior_messages");
    const candidates = jobActions([...immediate, "继续沟通"]);
    const entry = one(candidates);
    if (!entry) return result("unrecognized", {reason:"岗位头部沟通入口", candidates:candidates.length});
    if (actionText(entry) === "继续沟通") return result("ok");
    if (obscured(entry)) return result("unrecognized", {reason:"岗位入口被遮挡", candidates:1});
    entry.click();
    return result("clicked");
}
if (jobPage && ["destination", "close_popup", "continue_job"].includes(args.op)) {
    if (autoGreeting()) return result("automatic");
    const candidates = jobActions(["继续沟通"]);
    const entry = one(candidates);
    const popup = detailPopup(entry);
    if (popup) {
        if (popup.covered) return result("unrecognized", {reason:"岗位入口被遮挡", candidates:candidates.length});
        if (!popup.close && !popup.escape) return result("unrecognized", {reason:"页内弹框关闭控件", candidates:popup.count});
        if (args.op === "destination") return result("close_popup");
        if (args.op !== "close_popup") return result("unrecognized");
        if (popup.close) popup.close.click();
        else popup.escape.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", code: "Escape", bubbles: true}));
        return result("clicked");
    }
    if (!entry) return result(candidates.length ? "unrecognized" : "missing", {reason:"岗位头部继续沟通", candidates:candidates.length});
    if (args.op === "destination") return result("continue_job");
    if (args.op !== "continue_job") return result("missing");
    if (entry.matches("a[href]")) {
        const href = entry.getAttribute("href").trim();
        if (href && !href.startsWith("#") && !/^javascript:\s*(?:void\(0\))?;?$/i.test(href)) {
            if (entry.origin !== window.location.origin ||
                !(/^\/web\/geek\/chat(?:\/|$)/.test(entry.pathname) ||
                    (["localhost", "127.0.0.1"].includes(entry.hostname) && /^\/collect\/B-/.test(entry.pathname))))
                return result("wrong_thread");
            // 新窗口链接在当前受控标签导航，保留同一登录会话和后续回读。
            if (entry.target && entry.target !== "_self") return result("ok", {chat_url: entry.href});
        }
    }
    entry.click();
    return result("clicked");
}
const editSelector = "textarea, [contenteditable=true], [contenteditable=''], [contenteditable=plaintext-only]";
const editorsFor = root => shown(root, editSelector).filter(el => !disabled(el) && !el.readOnly && !el.closest("[data-chat-attachment]"));
const editorFor = root => one(editorsFor(root));
const historySelector = "[aria-label=聊天记录], [role=log], [data-chat-history], .message-list, .chat-history, .chat-record, .chat-message";
const sidebar = "nav, aside, [data-chat-thread], .user-list, .chat-user-list, .conversation-list, .chat-list-left";
const historyFor = root => {
    const lists = shown(root, historySelector).filter(el => !el.closest(sidebar));
    return one(lists.filter(el => !lists.some(other => other !== el && other.contains(el))));
};
const sendButtons = root => shown(root, actionSelector).filter(el => !el.closest("[data-chat-attachment]") && actionText(el) === "发送");
const exactSend = root => one(sendButtons(root));
function branch(parent, el) {
    while (el && el.parentElement !== parent) el = el.parentElement;
    return el;
}
function preceding(container, node) {
    const fields = [];
    for (let part = node; part !== container && part; part = part.parentElement) {
        for (let el = part.previousElementSibling; el; el = el.previousElementSibling) {
            if (visible(el) && !el.closest(sidebar)) fields.unshift(el);
        }
    }
    return fields;
}
function textParts(fields) {
    const parts = [];
    for (const field of fields) {
        const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode());) {
            const el = node.parentElement;
            if (el && !el.closest(sidebar + ", script, style") && visible(el) && trim(node.nodeValue))
                parts.push(normalize(node.nodeValue));
        }
    }
    return parts;
}
// 同时用岗位卡、输入提示和消息区界定右侧面板，左侧预览不能作核对依据。
let paneIssue = {reason:"聊天页面板", candidates:0};
function findPane() {
    const editors = editorsFor(document);
    const editor = one(editors);
    paneIssue = {reason:"聊天输入框", candidates:editors.length};
    if (!editor) return null;
    const views = shown(document, "a, button, [role=button], span, div").filter(el =>
        !el.closest(sidebar) && [...el.childNodes].some(node => node.nodeType === 3 && /查看(?:职位|岗位)/.test(node.nodeValue)) &&
        /^查看(?:职位|岗位)\s*[>›»〉]?$/u.test(safeText(el)));
    paneIssue = {reason:"聊天页面板", candidates:views.length};
    const view = one(views);
    if (!view) return null;
    let layout = null;
    for (let pane = editor.parentElement; pane && pane !== document.body; pane = pane.parentElement) {
        if (!pane.contains(view)) continue;
        if (pane.querySelector(sidebar)) break;
        const composer = branch(pane, editor);
        const hints = [editor.getAttribute("placeholder"), editor.getAttribute("data-placeholder"), editor.getAttribute("aria-placeholder"),
            editor.getAttribute("aria-label"), safeText(composer)];
        if (state().greetingEditor !== editor && !hints.some(h => /按enter键发送[,，]?按ctrl\+enter键换行/i.test((h || "").replace(/\s/g, "")))) continue;
        let history = historyFor(pane);
        if (!history) {
            const middle = [];
            const card = branch(pane, view);
            if (card === composer) continue;
            for (let el = card.nextElementSibling; el && el !== composer; el = el.nextElementSibling)
                if (visible(el)) middle.push(el);
            if (middle.length === 1 && middle[0].matches("section, div, ul, ol") &&
                (composer.compareDocumentPosition(middle[0]) & 2)) history = middle[0];
        }
        if (!history || history.contains(view) || history.contains(editor)) continue;
        const headers = preceding(pane, history);
        const card = headers.find(el => el === view || el.contains(view));
        if (card && headers.some(el => el !== view && textParts([el]).length > 1)) {
            const sends = sendButtons(pane);
            if (sends.length === 1) layout = {pane, history, headers, card, view, editor};
            else paneIssue = {reason:"聊天发送控件", candidates:sends.length};
        }
    }
    return layout;
}
let live = null;
const needsPane = args.op === "destination" || args.job_key || args.thread?.startsWith("panel:");
if (chatPage && needsPane && !identity(chat)) {
    live = findPane();
    if (live) chat = live.pane;
}
const headerSignature = () => live && JSON.stringify([textParts(live.headers), live.view.closest("a")?.pathname || ""]);
const signature = headerSignature();
let thread = identity(chat);
if (!thread && live) {
    const bytes = new TextEncoder().encode(signature);
    const hash = new Uint8Array(await window.crypto.subtle.digest("SHA-256", bytes));
    thread = "panel:" + Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}
const samePanel = () => visible(chat) && (live ? signature === headerSignature() &&
    live.headers.every(el => chat.contains(el) && visible(el)) && chat.contains(live.history) : identity(chat) === thread && history === historyFor(chat));
const history = chat && (live?.history || historyFor(chat));
function verifyJobPane() {
    if (!chatPage || !chat || !thread || !samePanel() || !args.company?.trim() || !args.title?.trim()) return "unrecognized";
    for (const [reason, count] of [["聊天输入框", editorsFor(chat).length], ["聊天发送控件", sendButtons(chat).length],
        ["聊天消息区", history && history.getAttribute("aria-busy") !== "true" ? 1 : 0]]) {
        if (count !== 1) {
            paneIssue = {reason, candidates:count};
            return "unrecognized";
        }
    }
    paneIssue = {reason:"聊天消息区", candidates:1};
    if (live) {
        const has = (els, expected) => textParts(els).some(text => text === normalize(expected) ||
            text.split(/\s*[·｜|]\s*/).includes(normalize(expected)));
        if (!has(live.headers, args.company) || !has([live.card], args.title)) return "wrong_thread";
        const link = live.view.closest("a[href]") || live.card.querySelector("a[href*='/job_detail/']");
        const jobID = link?.pathname?.match(/\/job_detail\/([^/]+)\.html$/)?.[1];
        if (jobID && jobID !== args.job_key) return "wrong_thread";
    } else {
        const company = shown(chat, "[data-chat-company], .chat-header .company-name, .chat-info .company-name");
        const title = shown(chat, "[data-chat-job], .chat-header .job-name, .chat-info .job-name");
        if (!company.length || !title.length) return "unrecognized";
        if (company.some(el => normalize(safeText(el)) !== normalize(args.company)) ||
            title.some(el => normalize(safeText(el)) !== normalize(args.title))) return "wrong_thread";
    }
    const key = chat.getAttribute("data-job-key");
    if (key && key !== args.job_key) return "wrong_thread";
    if (shown(chat, messageRows).some(el => !history.contains(el) && !el.closest(sidebar))) return "unrecognized";
    return "ok";
}
function firstConversation() {
    const status = verifyJobPane();
    if (status !== "ok") return status;
    const rows = messages();
    if (rows.some(row => ["in", "out"].includes(row.direction))) return "prior_messages";
    if (rows.some(row => row.direction !== "system")) return "unrecognized";
    // 空的布局包装可忽略。无法归类的文字、图片、附件、加载标记都不能证明没有消息。
    const walker = document.createTreeWalker(history, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
        const el = node.parentElement;
        if (trim(node.nodeValue) && visible(el) && !el.closest(messageRows + ", script, style")) return "unrecognized";
    }
    if (shown(history, "img, svg, video, audio, canvas, iframe, a, button, [aria-busy=true], [role=progressbar], .loading")
        .some(el => !el.closest(messageRows))) return "unrecognized";
    return "ok";
}
// 列表预览只用于选中联系人，回复证据只能来自核对后的右侧消息区。
if (args.op === "reply_select") {
    const items = shown(document, threadSelector + ", aside li, .user-list li, .chat-user-list li, .conversation-list li, .user-list .user-item, .chat-user-list .user-item")
        .filter(el => !chat?.contains(el));
    const exact = args.thread ? items.filter(el => identity(el) === args.thread) : [];
    const byJob = items.filter(el => el.getAttribute("data-job-key") === args.job_key);
    const byCompany = items.filter(el => shown(el, "span, b, strong, div").some(part =>
        part.children.length === 0 && normalize(safeText(part)) === normalize(args.company)));
    const matches = exact.length ? exact : byJob.length ? byJob : byCompany;
    const row = one(matches.filter(el => !matches.some(other => other !== el && el.contains(other))));
    if (!row || disabled(row)) return result("unrecognized");
    const key = identity(row);
    if (key && args.thread && !args.thread.startsWith("panel:") && key !== args.thread) return result("wrong_thread");
    const anchors = row.matches("a[href]") ? [row] : shown(row, "a[href]");
    if (anchors.length) {
        const link = one(anchors);
        if (!link || link.origin !== window.location.origin || link.href === window.location.href) return result("unrecognized");
        return result("ok", {chat_url:link.href});
    }
    if (shown(row, "button, input, [role=button]").length) return result("unrecognized");
    row.click();
    return result("clicked");
}
if (args.op === "reply_read") {
    const status = verifyJobPane();
    if (status !== "ok") return result(status);
    if (args.thread && thread !== args.thread) return result("wrong_thread");
    if (!args.thread) {
        const link = live?.view.closest("a[href]") || live?.card.querySelector("a[href*='/job_detail/']");
        const key = chat.getAttribute("data-job-key") || link?.pathname?.match(/\/job_detail\/([^/]+)\.html$/)?.[1];
        if (key !== args.job_key) return result("unrecognized");
    }
    const rowSelector = messageRows + ", .message-system";
    const rows = shown(history, rowSelector);
    // 嵌套节点、未加载的历史和未知消息不能作为三天无回复的依据。
    if (!rows.length || rows.some(el => el.parentElement?.closest(rowSelector)) ||
        shown(history, "[aria-busy=true], [role=progressbar], .loading, [data-has-more=true], .load-more").length)
        return result("unrecognized");
    const walker = document.createTreeWalker(history, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
        const el = node.parentElement;
        if (trim(node.nodeValue) && visible(el) && !el.closest(rowSelector + ", time, .message-time, script, style")) return result("unrecognized");
    }
    if (shown(history, "img, svg, video, audio, canvas, iframe, a, button").some(el => !el.closest(rowSelector))) return result("unrecognized");
    let greeted = false;
    for (const el of rows) {
        if (el.matches(".message-system, [data-message-direction=system]") || signalOf(el) || signalKinds.some(k => el.matches(signalSelectors[k]))) continue;
        const dir = el.getAttribute("data-message-direction") ||
            (el.matches(".item-myself, .is-self, .message-self") ? "out" : el.matches(".item-friend, .is-other") ? "in" : "");
        if (dir !== "in" && dir !== "out") return result("unrecognized");
        const kind = el.getAttribute("data-message-kind") || (el.querySelector(".message-image") ? "image" : "text");
        const body = el.querySelector("[data-message-body], .message-content, .text-content, .text");
        if (!["text", "image", "resume"].includes(kind) || el.querySelector("[class*='-card'], [data-card]") ||
            kind === "text" && (!body || !trim(safeText(body)))) return result("unrecognized");
        const text = body ? trim(safeText(body)) : "";
        if (dir === "in" && /^(?:[【\[]?自动回复|本消息(?:为|由).{0,12}自动|对方开启了自动回复|您正在与\s*Boss.{1,32}沟通|打招呼已发送|招呼已送达)/i.test(text)) continue;
        if (dir === "out" && kind === "text" && (!args.text || normalize(text) === normalize(args.text))) greeted = true;
        if (greeted && dir === "in") {
            const at = Number(el.getAttribute("data-message-time"));
            return result("ok", {replied:true, replied_at:Number.isSafeInteger(at) && at > 0 ? at : 0});
        }
    }
    return greeted ? result("ok", {replied:false}) : result("unrecognized");
}
if (args.op === "destination") {
    if (!chatPage) return result("wrong_thread");
    if (!chat || !thread) return result("missing", paneIssue);
    const status = firstConversation();
    if (status !== "ok") return result(status, status === "unrecognized" ? paneIssue : {});
    if (live) state().greetingEditor = live.editor;
    return result("ok", {threads: [{key: thread, url: window.location.href, job_key: args.job_key, label: ""}]});
}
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
        return result("ok", {chat_url:link.href});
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
    return thread === args.thread && samePanel() && Array.isArray(prior) && prior.length === current.length &&
        current.every((row, i) => row.id === prior[i].id && row.direction === prior[i].direction &&
            row.kind === prior[i].kind && row.text === prior[i].text && row.time === prior[i].time);
}
if (!sameLog()) return result("changed");
if (args.kind === "text") {
    if (args.job_key) {
        const status = firstConversation();
        if (status !== "ok" || autoGreeting()) return result(status === "ok" ? "wrong_thread" : status, status === "unrecognized" ? paneIssue : {});
    }
    const editor = editorFor(chat);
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
    const checked = args.job_key ? firstConversation() : "ok";
    if (!sameLog() || checked !== "ok" || (args.job_key && autoGreeting())) {
        if (!value && (editor instanceof HTMLTextAreaElement ? editor.value : editor.textContent) === args.text) {
            if (editor instanceof HTMLTextAreaElement) editor.value = "";
            else editor.textContent = "";
            editor.dispatchEvent(new InputEvent("input", {bubbles: true, inputType: "deleteContentBackward"}));
        }
        return result(checked === "ok" ? "changed" : checked);
    }
    if (!editor.isConnected || editor !== editorFor(chat) ||
        (editor instanceof HTMLTextAreaElement ? editor.value : editor.textContent) !== args.text) return result("not_clicked");
    if (args.op === "stage") return result("ok");
    if (args.op !== "send") return result("missing");
    const send = args.job_key ? exactSend(chat) : one(shown(chat, nativeButtons).filter(el => !disabled(el) && !el.closest("[data-chat-attachment]") &&
        (args.greeting ? safeText(el) === "发送" : ["发送", "发送消息"].includes(buttonText(el)))));
    if (!send || disabled(send) || (editor instanceof HTMLTextAreaElement ? editor.value : editor.textContent) !== args.text)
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
