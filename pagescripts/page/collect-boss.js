const shown = selector => Array.from(document.querySelectorAll(selector)).filter(visible);
const listCard = "li.job-card-wrapper, li.job-card-box";
const detailRoot = ".job-banner, .job-detail-box";
function text(node, limit = 300) {
    if (!node || !visible(node)) return "";
    const lines = node.innerText.split(/\r?\n/u).map(trim).filter(Boolean);
    return lines.join("\n").slice(0, limit);
}
const field = (root, selectors, limit) => {
    for (const selector of selectors) {
        for (const node of root.querySelectorAll(selector)) {
            const result = text(node, limit);
            if (result) return result;
        }
    }
    return "";
};
const prefix = (value, limit) => Array.from(value).slice(0, limit).join("");
function salaryFields(root, selectors) {
    const nodes = selectors.flatMap(selector => Array.from(root.querySelectorAll(selector))).filter(visible);
    const node = nodes.find(el => el.innerText.trim()) ?? nodes.find(el => el.textContent) ?? nodes[0];
    return {
        salary: text(node),
        salary_raw: prefix(node?.textContent ?? "", 40),
        salary_font: node ? prefix(getComputedStyle(node).fontFamily, 120) : "",
    };
}
const urlOf = (root, selector) => {
    const link = Array.from(root.querySelectorAll(selector)).find(node => visible(node) && node.hasAttribute("href"));
    return link?.href.slice(0, 4096) ?? "";
};
const pageState = {
    list_root: shown(listCard).length > 0,
    detail_root: shown(detailRoot).length > 0,
    login: shown(".header-login-btn, .job-empty-box .login-btn, [data-login-required]").length > 0,
    empty: shown(".job-empty-wrapper, .job-empty, .search-job-result .empty").length > 0,
    title: (document.title ?? "").slice(0, 200),
    notice: shown(".dialog-wrap, .boss-popup__wrapper, .geetest_panel, .geetest_holder, .verify-wrap, .page-verify, [role=alert], [role=alertdialog]")
        .slice(0, 8).map(node => text(node, 500)).join("\n"),
    body: "",
};
if (!pageState.list_root && !pageState.detail_root) pageState.body = text(document.body, 4000);
const cards = [];
if (args.mode === "list") {
    for (const node of shown(listCard).slice(0, 300)) {
        cards.push({
            href: urlOf(node, "a.job-card-left, a.job-name, a[href*='/job_detail/']"),
            title: field(node, [".job-name"]),
            company: field(node, [".company-name", ".boss-name"]),
            city: field(node, [".job-area", ".company-location"]),
            ...salaryFields(node, [".salary", ".job-salary"]),
            tags: Array.from(node.querySelectorAll(".tag-list li, .tag-list span")).filter(visible)
                .slice(0, 20).map(el => text(el, 60)).filter(Boolean),
        });
    }
}
const detail = {href: "", title: "", company: "", city: "", salary: "", salary_raw: "", salary_font: "", tags: [], jd: ""};
if (args.mode === "detail" && pageState.detail_root) {
    detail.href = urlOf(document, ".job-detail-box .more-job-btn, .job-card-wrap.active a.job-name");
    detail.title = field(document, [".job-banner h1", ".job-detail-info .job-name", ".job-detail-info h1"]);
    detail.company = field(document, [".sider-company .company-info a", ".job-company .company-name", ".job-card-wrap.active .boss-name"]);
    detail.city = field(document, [".text-city", ".job-detail-header .tag-list li:first-child"]);
    Object.assign(detail, salaryFields(document, [".job-banner .salary", ".job-detail-info .job-salary", ".job-detail-info .salary"]));
    detail.tags = shown(".text-degree, .job-keyword-list li, .job-detail-header .tag-list li").slice(0, 20).map(node => text(node, 60)).filter(Boolean);
    detail.jd = field(document, [".job-sec-text", ".job-detail-body .desc", ".job-detail-section .desc"], 26000);
}
const font_files = (globalThis.performance?.getEntriesByType?.("resource") ?? [])
    .filter(entry => /\.(?:woff2?|ttf|otf)$/iu.test(entry.name.split(/[?#]/u, 1)[0]))
    .slice(0, 10).map(entry => prefix(entry.name, 300));
return {state: pageState, cards, detail, font_files};
