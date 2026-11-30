const entry = target();
if (!entry) return {method: "", value: "", label: ""};
const el = entry.el;
const method = inputMethod(el);
let value = "", label = "";
if (method === "select") {
    value = el.value;
    if (value) label = el.selectedOptions[0]?.label ?? "";
} else if (method === "radio" || method === "checkbox") {
    value = method === "checkbox" ? String(el.checked) : el.checked ? el.value : "";
    if (method === "radio" && el.checked) label = labelOf(el);
} else if (method) {
    value = el.isContentEditable ? el.textContent : el.value;
}
return {method, value, label};
