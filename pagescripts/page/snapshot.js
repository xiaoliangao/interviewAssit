const refs = new Map();
state().refs = refs;
const nodes = [];
const parents = new Map();
const privateValues = new Set();
for (const field of document.querySelectorAll("input, textarea, select, [contenteditable=true], [contenteditable=plaintext-only], [role=textbox], [role=combobox]")) {
    if (buttonInput(field)) continue;
    if (field instanceof HTMLInputElement && ["checkbox", "radio"].includes(field.type) && !field.checked) continue;
    const raw = field.type === "file" ? Array.from(field.files, file => file.name) :
        "value" in field ? [field.value] : [field.textContent];
    for (const value of raw) if (value && trim(value)) privateValues.add(trim(value));
}
const values = [...privateValues].sort((a, b) => b.length - a.length);
function hideValues(text) {
    const parts = values.filter(value => value.length > 1 || value === text);
    let result = "", rest = text;
    while (rest) {
        let start = -1, size = 0;
        for (const value of parts) {
            const index = rest.indexOf(value);
            if (index >= 0 && (start < 0 || index < start)) {
                start = index;
                size = value.length;
            }
        }
        if (start < 0) break;
        result += rest.slice(0, start) + "[表单资料]";
        rest = rest.slice(start + size);
    }
    return result + rest;
}
// 样式化上传区可以关联隐藏的原生文件框。只用可见控件或当前分组作入口。
const proxyFiles = new Map();
const duplicateProxies = new Set();
const controlsByID = new Map();
for (const candidate of document.querySelectorAll("[aria-controls]")) {
    if (!visible(candidate)) continue;
    for (const id of trim(candidate.getAttribute("aria-controls") ?? "").split(" ")) {
        if (id && !controlsByID.has(id)) controlsByID.set(id, candidate);
    }
}
const fileLabel = el => labelOf(el, safeText(el));
for (const file of document.querySelectorAll("input[type=file]")) {
    if (visible(file)) continue;
    let proxy = controlsByID.get(file.id) ?? Array.from(file.labels ?? []).find(el => visible(el) && fileLabel(el));
    for (let parent = file.parentElement; !proxy && parent && !parent.matches("form, main, body"); parent = parent.parentElement) {
        if (parent.hidden || parent.inert || parent.getAttribute("aria-hidden") === "true") break;
        if (visible(parent) && fileLabel(parent) && parent.querySelectorAll("input[type=file]").length === 1) proxy = parent;
    }
    if (!proxy) continue;
    if (proxyFiles.has(proxy)) duplicateProxies.add(proxy);
    proxyFiles.set(proxy, file);
}
for (const proxy of duplicateProxies) proxyFiles.delete(proxy);
const seenFiles = new Set();
const elements = new Set([...document.querySelectorAll(controls + ", h1, h2, h3, h4, h5, h6, form, fieldset, section, main, dialog, nav, ol, ul, li, label[for], [data-dropzone], [data-upload]"), ...proxyFiles.keys()]);
for (const el of elements) {
    if (nodes.length >= 256) break;
    if (!visible(el) || el.closest("[role=option], [role=listbox]")) continue;
    const native = roleOf(el);
    const file = proxyFiles.get(el) ?? ((native === "file" || !native || native === "button") ? fileInput(el) : null);
    if (file && (duplicateProxies.has(el) || seenFiles.has(file))) continue;
    if (file) seenFiles.add(file);
    const role = file ? "file" : native;
    if (!role) continue;
    const isField = fieldRoles.has(role) || role === "file";
    const hasText = ["heading", "button", "link", "tab", "menuitem", "treeitem"].includes(role);
    const buttonValue = buttonInput(el) && role === "button" ? el.value : "";
    const legend = el instanceof HTMLFieldSetElement ? el.querySelector("legend") : null;
    const name = cut(hideValues(labelOf(el, legend ? safeText(legend) : hasText || file ? safeText(el) || buttonValue : "") ||
        (file ? labelOf(file) : "")), 2000);
    let filled = null;
    if (isField) {
        if (file) filled = !!file.files?.length;
        else if ("checked" in el && ["checkbox", "radio"].includes(role)) filled = el.checked;
        else if ("value" in el) filled = !!el.value;
        else if (el.isContentEditable) filled = !!trim(el.textContent);
        else filled = el.getAttribute("aria-checked") === "true" || !!el.getAttribute("aria-valuetext");
    }
    let parent = el.parentElement;
    while (parent && !parents.has(parent)) parent = parent.parentElement;
    const ref = "e" + (args.base + nodes.length);
    const available = el instanceof HTMLSelectElement ? el.options.length :
        isSearchSelect(el) ? listBoxes(el).reduce((sum, box) => sum + box.querySelectorAll("[role=option]").length, 0) : null;
    nodes.push({ref, parent: parent ? parents.get(parent) : -1, role, name,
        required: isField && (!!el.required || el.getAttribute("aria-required") === "true" ||
            !!file?.required || file?.getAttribute("aria-required") === "true"),
        filled, disabled: disabled(el) || (file ? disabled(file) : false), options: available === null ? null : Math.min(available, 1000000),
        ...(file ? {accept: cut(file.accept, 256)} : {})});
    refs.set(ref, {el, file});
    parents.set(el, nodes.length - 1);
}
return {nodes, step: stepFor(document.body)};
