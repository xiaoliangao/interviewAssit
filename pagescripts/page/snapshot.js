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
const elements = document.querySelectorAll(controls + ", h1, h2, h3, h4, h5, h6, form, fieldset, section, main, dialog, nav, ol, ul, li, label[for], [data-dropzone], [data-upload]");
for (const el of elements) {
    if (nodes.length >= 256) break;
    if (!visible(el) || el.closest("[role=option], [role=listbox]")) continue;
    const native = roleOf(el);
    const file = (native === "file" || !native || native === "button") ? fileInput(el) : null;
    const role = file ? "file" : native;
    if (!role) continue;
    const isField = fieldRoles.has(role) || role === "file";
    const hasText = ["heading", "button", "link", "tab", "menuitem", "treeitem"].includes(role);
    const buttonValue = buttonInput(el) && role === "button" ? el.value : "";
    const legend = el instanceof HTMLFieldSetElement ? el.querySelector("legend") : null;
    const name = cut(hideValues(labelOf(el, legend ? safeText(legend) : hasText ? safeText(el) || buttonValue : "")), 2000);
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
        required: isField && (!!el.required || el.getAttribute("aria-required") === "true"),
        filled, disabled: disabled(el) || (file ? disabled(file) : false), options: available === null ? null : Math.min(available, 1000000)});
    refs.set(ref, {el});
    parents.set(el, nodes.length - 1);
}
return {nodes, step: stepFor(document.body)};
