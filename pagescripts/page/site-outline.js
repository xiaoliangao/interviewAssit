// 文字只收录固定控件文案；标识符也可能夹带账号、姓名或会话标识。
const labels = new Set(("发送 发送消息 关闭 取消 确认 确定 更多 表情 图片 发简历 发送简历 换电话 换微信 " +
    "查看职位 查看岗位 继续沟通 立即沟通 立即开聊 开始沟通 打招呼 订阅回复消息 × ✕ ✖").split(" "));
const hints = new Set([...labels, "聊天记录", "消息", "聊天输入框", "请简短描述您的问题",
    "按Enter键发送，按Ctrl+Enter键换行", "请输入消息", "输入消息", "请输入"]);
const words = new Set(("a b c i v icon svg iconfont app page root wrap wrapper box container con containerwrap " +
    "chat geek boss im web message msg history record conversation dialog modal popup pop mask overlay layer " +
    "header head top title name company job position salary city address work info detail desc card tag label " +
    "body main middle center left right side sidebar panel area section inner outer content list item row group " +
    "active current selected focus show visible open empty loading scroll scroller scrollbar scrollview " +
    "user friend contact people person bossname figure avatar time date text tip tips notice system " +
    "self myself other opposite receive received send sent sender reply read unread status state " +
    "editor edit input textarea editable placeholder footer bottom tool tools toolbar bar buttons button btn " +
    "primary submit close cancel clear emoji emotion image picture resume phone wechat exchange more link " +
    "action operate operation op greet greeting subscribe qr qrcode code el ui dialogwrap dialogcontainer " +
    "flex fl fr inline block line namebox badge new last latest highlight hover disabled enabled clearfix " +
    "textcard loadingmore pull refresh messagecard listbox chatbox chatroom chatlist textinput " +
    "recruiter visible history role data thread key id direction attachment conversationid index " +
    "gray grey black blue orange green white red small large normal default border radius short long " +
    "base banner headhunter business companyname real online dot rich richtext textedit form control " +
    "highlighted menu chatwin chatwindow chatrecord view window tab popover mini expand collapse " +
    "one two second first last prefix suffix common cardwrap dialogbody dialogfooter dialogheader").split(" "));
const structural = value => {
    if (!/^[a-zA-Z][a-zA-Z_-]{0,63}$/.test(value)) return false;
    return value.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase().split(/[-_]+/).every(word => words.has(word));
};
const tags = new Set("body main section article nav aside header footer div span p a h1 h2 h3 h4 ul ol li dl dt dd form label input button textarea img svg i em strong b dialog iframe".split(" "));
const isControl = el => el.matches("button, a, [role=button], input[type=button], input[type=submit], .btn, [class*=btn-]");
function shortLabel(el) {
    if (!isControl(el)) return "";
    const label = safeText(el) || el.getAttribute("aria-label") || "";
    return labels.has(label) && [...label].length <= 8 ? label : "";
}
function describe(el, depth) {
    const node = {tag: tags.has(el.localName) ? el.localName : "element", depth, visible: true};
    if (structural(el.id)) node.id = el.id;
    const classes = Array.from(el.classList).filter(structural).slice(0, 8);
    if (classes.length) node.class = classes.join(" ");
    // 只返回会话属性的名称，方便判断可用的身份依据。
    const attrs = el.getAttributeNames().filter(name => name.startsWith("data-") && structural(name)).slice(0, 12);
    if (attrs.length) node.attrs = attrs;
    const role = roleOf(el);
    if (role) node.role = role;
    for (const attr of ["aria-label", "placeholder"]) {
        const value = el.getAttribute(attr);
        if (value !== null) node[attr] = hints.has(value) ? value : "…";
    }
    const editable = el.getAttribute("contenteditable");
    if (editable !== null) node.contenteditable = ["true", "false", "plaintext-only", ""].includes(editable) ? editable : "…";
    const text = shortLabel(el);
    if (text) node.text = text;
    return node;
}
const buttons = new Set();
for (const el of document.querySelectorAll("button, a, [role=button], input[type=button], input[type=submit], .btn, [class*=btn-]")) {
    const label = shortLabel(el);
    if (label && visible(el)) buttons.add(label);
}
const roots = new Set();
const editors = [...document.querySelectorAll("textarea, [contenteditable]:not([contenteditable=false]), [role=textbox]")].filter(visible);
for (const el of document.querySelectorAll("dialog, [role=dialog], [role=alertdialog], [aria-modal=true], .dialog-wrap, .dialog-container, [data-boss-chat], .chat-conversation, .chat-box")) {
    if (visible(el)) roots.add(el);
}
// 取输入区本身及其外层。整页的八层深度有时只够走到联系人列表。
for (const el of editors.slice(0, 4)) {
    let parent = el;
    for (let i = 0; parent && i <= 8; i++, parent = parent.parentElement) {
        if (i === 2 || i === 5 || i === 8 || parent === document.body) roots.add(parent);
        if (parent === document.body) break;
    }
}
if (document.body) roots.add(document.body);
const outline = [];
function walk(el, depth, limit) {
    if (outline.length >= limit || depth > 8 || !visible(el)) return;
    outline.push(describe(el, depth));
    if (depth === 8) return;
    const seen = new Set();
    for (const child of el.children) {
        if (outline.length >= limit) break;
        if (!visible(child)) continue;
        const key = JSON.stringify(describe(child, depth + 1));
        if (seen.has(key) && !child.querySelector("textarea, [contenteditable=true], [role=textbox]")) continue;
        seen.add(key);
        walk(child, depth + 1, limit);
    }
}
for (const root of roots) walk(root, 0, Math.min(512, outline.length + 128));
return {buttons: [...buttons], outline};
