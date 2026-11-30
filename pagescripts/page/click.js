const entry = target();
if (!entry?.checked || !canClick(entry.el) || (args.submit && entry.submitted)) return "not_clicked";
const before = entry.checked;
const current = clickContext(entry.el);
if (args.submit && (current.features.unsafeLink || current.features.type === "reset" ||
    !["button", "link"].includes(current.features.role))) return "not_clicked";
if (before.form !== current.form || before.group !== current.group || before.href !== current.href ||
    before.formAction !== current.formAction || before.method !== current.method ||
    Object.keys(current.features).some(key => current.features[key] !== args.expected[key])) return "changed";
// 同一个编号重复传入时，已经授予的点击机会不会被重新消耗。
if (args.submit) entry.submitted = true;
entry.checked = null;
entry.el.click();
return "clicked";
