// 第 1 步的原生宿主把同一个 JSON 实参叫作 data。
const args = typeof input === "undefined" ? data : input;
const controls = "button, a[href], input, select, textarea, summary, [contenteditable], [role]";
const fieldRoles = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider", "checkbox",
    "radio", "switch"]);
const clickRoles = new Set(["button", "link", "checkbox", "radio", "switch", "tab", "menuitem",
    "menuitemcheckbox", "menuitemradio", "treeitem"]);
const snapshotRoles = new Set([...fieldRoles, ...clickRoles, "heading", "group", "form", "region",
    "main", "dialog", "alertdialog", "navigation", "list", "listitem", "file", "separator"]);
const explicitRole = el => el.getAttribute("role")?.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
function roleOf(el) {
    const role = explicitRole(el);
    if (role) return snapshotRoles.has(role) ? role : "";
    if (el instanceof HTMLInputElement) {
        if (["button", "submit", "reset", "image"].includes(el.type)) return "button";
        if (["file", "checkbox", "radio"].includes(el.type)) return el.type;
        if (el.type === "hidden") return "";
        if (el.type === "search") return "searchbox";
        if (el.type === "number") return "spinbutton";
        if (el.type === "range") return "slider";
        return "textbox";
    }
    if (el instanceof HTMLSelectElement) return "combobox";
    if (el instanceof HTMLTextAreaElement || el.isContentEditable) return "textbox";
    if (el instanceof HTMLButtonElement || el.localName === "summary") return "button";
    if (el instanceof HTMLAnchorElement && el.hasAttribute("href")) return "link";
    if (/^h[1-6]$/.test(el.localName)) return "heading";
    return ({form: "form", fieldset: "group", section: "region", main: "main", nav: "navigation",
        dialog: "dialog", ul: "list", ol: "list", li: "listitem"})[el.localName] ?? "";
}
function visible(el) {
    if (!el?.isConnected || !el.getClientRects().length) return false;
    if (["hidden", "collapse"].includes(getComputedStyle(el).visibility)) return false;
    for (let ancestor = el; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor.hidden || ancestor.inert || ancestor.getAttribute("aria-hidden") === "true") return false;
        const style = getComputedStyle(ancestor);
        if (style.display === "none" || style.opacity === "0" || style.contentVisibility === "hidden") return false;
    }
    return true;
}
const disabled = el => el.matches(":disabled") || !!el.closest("[aria-disabled=true], [inert]");
const trim = text => text.replace(/\s+/g, " ").trim();
const normalize = text => trim(text.normalize("NFKC")).toLowerCase();
const cut = (text, limit = 160) => Array.from(trim(text)).slice(0, limit).join("");
const fieldValueNodes = "input, textarea, select, option, [contenteditable], [role=textbox], [role=combobox], [role=listbox], [role=option], script, style, template, svg";
function safeText(el, ownOption = false) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let text = "";
    for (let child, n = 0; n < 512 && (child = walker.nextNode()); n++) {
        const valueNode = child.parentElement?.closest(fieldValueNodes);
        if (!valueNode || (ownOption && valueNode === el)) text += " " + child.nodeValue.slice(0, 1000);
        if (text.length > 4000) break;
    }
    return trim(text);
}
function labelOf(el, text = "") {
    const ariaLabels = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).slice(0, 12)
        .map(id => document.getElementById(id)).filter(Boolean).map(safeText).join(" ");
    const labels = Array.from(el.labels ?? []).slice(0, 12).map(safeText).join(" ");
    return trim(ariaLabels) || trim(el.getAttribute("aria-label") ?? "") || trim(labels) ||
        trim(el.getAttribute("title") ?? "") || trim(el.getAttribute("placeholder") ?? "") || text;
}
function fileInput(el) {
    if (el instanceof HTMLInputElement && el.type === "file") return el;
    if (el instanceof HTMLLabelElement && el.control?.matches("input[type=file]")) return el.control;
    const targets = ["aria-controls", "data-input", "data-file-input"]
        .map(attr => el.getAttribute(attr)?.replace(/^#/, "")).filter(Boolean);
    const named = targets.map(id => document.getElementById(id)).filter(node => node?.matches("input[type=file]"));
    if (named.length) return named.every(node => node === named[0]) ? named[0] : null;
    const dropZone = el.matches("[data-dropzone], [data-upload]") ||
        /(?:drop.?zone|upload|拖放|上传)/i.test([el.id, el.className, labelOf(el, safeText(el))].join(" "));
    if (!dropZone) return null;
    for (const container of [el, el.parentElement]) {
        const files = container?.querySelectorAll("input[type=file]");
        if (files?.length) return files.length === 1 ? files[0] : null;
    }
    return null;
}
function state() {
    return globalThis.__cvPageTools ??= {refs: new Map()};
}
function target() {
    const entry = state().refs.get(args.ref);
    return entry && visible(entry.el) ? entry : null;
}
const nextWords = /^(?:下一步|继续|next|continue)[.!。！>]*/iu;
function stepFor(el) {
    if (!el) return null;
    for (let section = el; section; section = section.parentElement) {
        if (!section.matches("form, section, main, [role=group], [role=dialog], [data-step], body")) continue;
        const active = Array.from(section.querySelectorAll("[aria-current=step]")).filter(visible);
        if (active.length === 1) {
            const item = active[0];
            const listItem = item.closest("li, [role=listitem]") ?? item;
            const list = listItem.parentElement;
            if (list?.matches("ol, ul, [role=list]")) {
                const items = Array.from(list.children).filter(node => node.matches("li, [role=listitem]"));
                const index = items.indexOf(listItem);
                if (index >= 0 && items.length > 1 && items.length <= 100) {
                    return {current: index + 1, total: items.length};
                }
            }
        }
        const heading = Array.from(section.querySelectorAll("h1, h2, h3, [role=heading], [data-step-label]"))
            .filter(visible).map(node => cut(safeText(node), 80)).join(" ");
        const match = heading.match(/(?:第\s*(\d{1,3})\s*步\s*[\/／共]\s*(?:共\s*)?(\d{1,3})|(?:step|步骤)\s*(\d{1,3})\s*(?:[\/／]|of|共)\s*(\d{1,3}))/i);
        if (match) {
            const current = Number(match[1] ?? match[3]), total = Number(match[2] ?? match[4]);
            if (current >= 1 && current <= total && total <= 100) return {current, total};
        }
    }
    return null;
}
const buttonInput = el => el instanceof HTMLInputElement && ["button", "submit", "reset", "image"].includes(el.type);
const nativeButtons = "button, input[type=button], input[type=submit], input[type=image], [role=button]";
const primaryButton = "[data-primary]:not([data-primary=false]), .primary, .btn-primary, .button-primary";
function clickContext(el) {
    const form = el.form ?? el.closest("form, [role=form]");
    const scope = form ?? el.closest("section, main, [role=dialog], [role=group]") ?? document.body;
    const group = el.closest("[data-step], fieldset, [role=group]") ?? scope;
    const buttons = Array.from(scope.querySelectorAll(nativeButtons)).filter(node => visible(node) && !disabled(node));
    if (form instanceof HTMLFormElement) {
        for (const node of form.elements) {
            if (!scope.contains(node) && node.matches(nativeButtons) && visible(node) && !disabled(node)) buttons.push(node);
        }
    }
    const indexed = buttons.indexOf(el);
    const lastButton = indexed !== -1 && indexed === buttons.length - 1;
    const primaries = buttons.filter(node => node.matches(primaryButton));
    const step = stepFor(group);
    const finalStep = !!step && step.current === step.total;
    const isNativeButton = el.matches(nativeButtons);
    const text = safeText(el);
    const aria = trim(el.getAttribute("aria-label") ?? "");
    const title = trim(el.getAttribute("title") ?? "");
    const value = buttonInput(el) ? trim(el.value) : "";
    const formAction = el.getAttribute("formaction") ?? form?.getAttribute("action") ?? "";
    const href = el.getAttribute("href") ?? "";
    const features = {
        text: cut(text, 400), label: cut(labelOf(el), 400), aria: cut(aria, 400), title: cut(title, 400),
        value: cut(value, 400), type: el.type ?? "", role: roleOf(el), form: !!form,
        hasNext: buttons.some(node => node !== el && nextWords.test(normalize(labelOf(node,
            safeText(node) || (buttonInput(node) ? node.value : ""))))),
        iconOnly: isNativeButton && !text.replace(/[\p{S}\p{P}\s]/gu, "") && !value && el.type !== "submit",
        lastButton, finalStep, solePrimary: primaries.length ? primaries.length === 1 && primaries[0] === el :
            isNativeButton && buttons.length === 1 && buttons[0] === el,
        unsafeLink: /^\s*(?:javascript|data|mailto|tel):/i.test(href),
        overlong: [text, value, aria, title, labelOf(el)].some(part => part.length > 400)
    };
    return {features, form, group, formAction, href, method: el.getAttribute("formmethod") ?? form?.getAttribute("method")};
}
function canClick(el) {
    return clickRoles.has(roleOf(el)) && !disabled(el) && typeof el.click === "function";
}
function setValue(el, value, property = "value") {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), property)?.set;
    if (!setter) return false;
    setter.call(el, value);
    return true;
}
function emitValue(el) {
    el.dispatchEvent(new Event("input", {bubbles: true, composed: true}));
    el.dispatchEvent(new Event("change", {bubbles: true}));
}
function inputMethod(el) {
    if (el instanceof HTMLTextAreaElement || el.isContentEditable) return "text";
    if (el instanceof HTMLSelectElement && !el.multiple) return "select";
    if (!(el instanceof HTMLInputElement)) return "";
    if (["date", "month"].includes(el.type)) return el.type;
    if (["text", "search", "email", "tel", "url", "number"].includes(el.type)) return "text";
    if (["checkbox", "radio"].includes(el.type)) return el.type;
    return "";
}
function listBoxes(el) {
    const ids = [el.getAttribute("aria-controls"), el.getAttribute("aria-owns")]
        .flatMap(ids => (ids ?? "").split(/\s+/)).filter(Boolean);
    if (ids.length) {
        const boxes = ids.map(id => document.getElementById(id)).filter(node => node?.matches("[role=listbox]"));
        return [...new Set(boxes)];
    }
    const widget = el.closest("[role=combobox]")?.parentElement ?? el.parentElement;
    return [...(widget?.querySelectorAll("[role=listbox]") ?? [])];
}
function isSearchSelect(el) {
    return el instanceof HTMLInputElement && (explicitRole(el) === "combobox" ||
        ["list", "both"].includes(el.getAttribute("aria-autocomplete")));
}
