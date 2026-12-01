const submitWords = /提交|确认投递|完成申请|确认申请|\b(?:submit|confirm|finish)\b/i;
const finalControl = node => {
    const el = node?.closest?.("button, input[type=submit], [role=button]");
    if (!el || !visible(el) || disabled(el)) return false;
    const label = trim(el.getAttribute("aria-label") || el.innerText || el.value || "").normalize("NFKC");
    if (/下一步|next|保存草稿|save draft|上一步|previous/i.test(label)) return false;
    return submitWords.test(label) || (/^(?:投递|apply)$/i.test(label) && !!el.closest("form"));
};

const options = args ?? {};
if (options.file) {
    const file = state().refs?.get(options.file)?.file;
    return file?.files?.length === 1 && file.files[0].name === "resume.pdf";
}
// 只把随机编号和变化标记跨文档保存。原值留在隔离环境里的控件闭包。
const storageKey = token => "__cv_apply_" + token;
const loadChanges = token => {
    try { return JSON.parse(window.sessionStorage.getItem(storageKey(token))) ?? {}; }
    catch { return {}; }
};
const saveChanges = (token, changes) => {
    try { window.sessionStorage.setItem(storageKey(token), JSON.stringify(changes)); }
    catch { /* 有些嵌入页面不允许会话存储。 */ }
};
if (!globalThis.__cvApplySubmission) {
    const signal = {observed: false, enterAt: -Infinity, fields: new Map(), committed: new Map()};
    const valueOf = el => {
        if (el instanceof HTMLInputElement && ["checkbox", "radio"].includes(el.type)) return el.checked ? el.value : null;
        return el.isContentEditable ? el.textContent : "value" in el ? el.value :
            el.getAttribute("aria-valuetext") ?? el.getAttribute("aria-checked");
    };
    signal.valueOf = valueOf;
    const remember = (submitted, event) => {
        for (const [token, entries] of signal.fields) {
            const record = loadChanges(token);
            const pending = {...record.pending};
            const changed = submitted ? {...pending, ...record.submitted} : pending;
            for (const [index, {el, baseline}] of entries) {
                if (!el.isConnected || (!submitted && event?.target && el !== event.target && !el.contains(event.target) &&
                    !(el instanceof HTMLInputElement && el.type === "radio" && event.target.name === el.name))) continue;
                if (valueOf(el) !== baseline) changed[index] = true;
                else delete changed[index];
            }
            if (submitted) signal.committed.set(token, changed);
            saveChanges(token, submitted ? {pending: {}, submitted: changed} : {pending: changed, submitted: record.submitted});
        }
    };
    const noteSubmit = () => {
        signal.observed = true;
        remember(true);
    };
    document.addEventListener("input", e => { if (e.isTrusted) remember(false, e); }, true);
    document.addEventListener("change", e => { if (e.isTrusted) remember(false, e); }, true);
    window.addEventListener("pagehide", () => { if (!signal.observed) remember(false); }, true);
    globalThis.__cvApplySubmission = signal;
    document.addEventListener("click", e => {
        if (e.isTrusted && finalControl(e.target)) noteSubmit();
    }, {capture: true, passive: true});
    document.addEventListener("keydown", e => {
        if (e.isTrusted && e.key === "Enter") signal.enterAt = performance.now();
    }, {capture: true, passive: true});
    document.addEventListener("submit", e => {
        if (e.isTrusted && performance.now() - signal.enterAt < 600 &&
            finalControl(e.submitter)) noteSubmit();
    }, {capture: true, passive: true});
}

const signal = globalThis.__cvApplySubmission;
if (typeof options.token === "string" && /^[a-f0-9]{32}$/.test(options.token)) {
    if (Number.isSafeInteger(options.changed)) {
        return signal.committed.get(options.token)?.[options.changed] === true ||
            loadChanges(options.token).submitted?.[options.changed] === true;
    }
    if (!signal.fields.has(options.token)) signal.fields.set(options.token, new Map());
    if (typeof options.ref === "string" && Number.isSafeInteger(options.index)) {
        const el = state().refs?.get(options.ref)?.el;
        if (!el) return false;
        signal.fields.get(options.token).set(options.index, {el, baseline: signal.valueOf(el)});
        return true;
    }
}
return signal.observed;
