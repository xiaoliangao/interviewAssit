const entry = target();
if (!entry || disabled(entry.el) || entry.el.readOnly) return "unavailable";
const el = entry.el;
const method = inputMethod(el);
if (args.search) {
    const search = el instanceof HTMLInputElement && ["search", "text"].includes(el.type) &&
        (el.type === "search" || roleOf(el) === "searchbox" || !!el.closest("search, [role=search]"));
    if (!search || isSearchSelect(el) || !setValue(el, args.value)) return "unsupported";
} else if (isSearchSelect(el)) {
    const expected = normalize(args.value);
    if (!expected || method !== "text") return "unmatched";
    if (normalize(el.value) === expected && el.getAttribute("aria-expanded") === "false") return "filled";
    const optionLabel = node => normalize(node.getAttribute("aria-label") ?? safeText(node, true));
    const options = () => listBoxes(el).flatMap(box => [...box.querySelectorAll("[role=option]")]);
    const seen = new Map(options().filter(visible).map(node => [node, optionLabel(node)]));
    const query = Array.from(args.value.trim()).slice(0, 3).join("");
    el.focus();
    if (!setValue(el, query)) return "unsupported";
    el.dispatchEvent(new InputEvent("input", {bubbles: true, composed: true, inputType: "insertText", data: query}));
    const deadline = performance.now() + 2500;
    while (performance.now() < deadline) {
        if (!visible(el) || disabled(el) || el.value !== query) return "unavailable";
        const matches = options().filter(node => node instanceof HTMLElement && visible(node) &&
            !disabled(node) && !node.closest("a, button, input, label, [role=button], [type=submit]") &&
            optionLabel(node) === expected);
        if (matches.length === 1 && seen.get(matches[0]) !== expected) {
            matches[0].click();
            return "filled";
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return "unmatched";
} else if (method === "select") {
    const expected = normalize(args.value);
    const options = [...el.options].filter(option => option.value && !disabled(option));
    const matches = expected ? options.filter(option =>
        normalize(option.label) === expected || normalize(option.value) === expected) : [];
    if (matches.length !== 1) return "unmatched";
    el.selectedIndex = matches[0].index;
} else if (method === "date" || method === "month") {
    const date = method === "date" ? args.date : args.month;
    if (!date || !setValue(el, date) || el.value !== date) return "unmatched";
} else if (method === "checkbox") {
    const expected = normalize(args.value);
    const yes = ["true", "1", "yes", "是"].includes(expected), no = ["false", "0", "no", "否"].includes(expected);
    if ((!yes && !no) || !setValue(el, yes, "checked")) return "unmatched";
} else if (method === "radio") {
    const expected = normalize(args.value);
    if (!expected || ![normalize(el.value), normalize(labelOf(el))].includes(expected) ||
        !setValue(el, true, "checked")) return "unmatched";
} else if (method === "text") {
    if (el.isContentEditable) el.textContent = args.value;
    else if (!setValue(el, args.value)) return "unsupported";
} else return "unsupported";
emitValue(el);
return "filled";
