const input = document.querySelector(data.input);
if (!(input instanceof HTMLInputElement) || input.disabled || input.readOnly ||
    !["text", "search"].includes(input.type)) {
    throw new Error("找不到可用的搜索框");
}
const normalize = label => label.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const expected = normalize(data.exact);
if (!expected || !data.query || data.timeoutMs <= 0) {
    throw new Error("缺少搜索条件");
}

const seen = new Set(document.querySelectorAll(data.options));
const deadline = performance.now() + data.timeoutMs;
input.focus();
input.value = data.query;
input.dispatchEvent(new InputEvent("input", {bubbles: true, data: data.query}));

while (performance.now() < deadline) {
    const candidates = [...document.querySelectorAll(data.options)].filter(option =>
        option instanceof HTMLElement && option.getAttribute("role") === "option" &&
        !option.closest("a, [type=submit], [aria-disabled=true], [disabled]") &&
        !(option instanceof HTMLButtonElement && option.form && option.type === "submit") &&
        option.getClientRects().length > 0 && normalize(option.textContent) === expected
    );
    // 页面可能保留上一次查询的选项。只点这次查询出现的唯一匹配。
    if (candidates.length === 1 && !seen.has(candidates[0])) {
        candidates[0].click();
        return {label: candidates[0].textContent.trim()};
    }
    await new Promise(resolve => setTimeout(resolve, 50));
}
throw new Error("搜索超时或匹配不唯一");
