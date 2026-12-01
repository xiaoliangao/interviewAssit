const rootSelectors = [
    ["feishu", "[data-ats=feishu], .job-post-detail, .positionDetail"],
    ["moka", "[data-ats=moka], .moka-job-detail, .job-detail-wrapper"],
    ["beisen", "[data-ats=beisen], .beisen-job-detail, .recruitment-detail"],
];
const excluded = fieldValueNodes + ", noscript, nav, footer, form, [role=navigation], [role=dialog]";
function reading(node, limit = 36000) {
    if (!node) return "";
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let result = "";
    let visited = 0;
    let previousBlock = null;
    for (let child; result.length < limit && visited++ < 10000 && (child = walker.nextNode());) {
        const text = trim(child.nodeValue.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu, ""));
        const parent = child.parentElement;
        if (!text || !parent || parent.closest(excluded) || !visible(parent)) continue;
        const style = getComputedStyle(parent);
        const bounds = parent.getBoundingClientRect();
        if (parseFloat(style.fontSize) === 0 || bounds.right + window.scrollX < 0 || bounds.bottom + window.scrollY < 0) continue;
        const block = parent.closest("p, li, h1, h2, h3, h4, dt, dd, div, section, [itemprop]");
        result += (block && block !== previousBlock ? "\n" : " ") + text;
        previousBlock = block;
    }
    return result.slice(0, limit).trim();
}
function first(root, selectors, limit = 300) {
    for (const selector of selectors) {
        for (const node of root.querySelectorAll(selector)) {
            if (!visible(node)) continue;
            const value = reading(node, limit);
            if (value) return value;
        }
    }
    return "";
}
const inferred = rootSelectors.find(([, selector]) => document.querySelector(selector));
const generator = document.querySelector("meta[name=generator]")?.getAttribute("content") ?? "";
const ats = inferred?.[0] ?? ([["飞书招聘", "feishu"], ["moka", "moka"], ["北森", "beisen"]]
    .find(([mark]) => generator.toLowerCase().includes(mark))?.[1] ?? "");
const root = document.querySelector("[itemscope][itemtype*='JobPosting'], [data-job-detail], .job-post-detail, .positionDetail, .moka-job-detail, .job-detail-wrapper, .beisen-job-detail, .recruitment-detail") ??
    document.querySelector("main, [role=main], article") ?? document.body ?? document.documentElement;
const labels = {
    "公司": "company", "招聘公司": "company", "招聘单位": "company", "用人单位": "company",
    "职位名称": "title", "岗位名称": "title",
    "工作城市": "city", "工作地点": "city", "所在城市": "city", "招聘城市": "city", "工作地区": "city",
    "职位编号": "id", "岗位编号": "id", "招聘编号": "id",
    "招聘类型": "type", "职位类型": "type", "岗位性质": "type",
    "招聘对象": "graduation", "毕业届次": "graduation", "届次": "graduation",
    "截止时间": "deadline", "截止日期": "deadline", "网申截止": "deadline", "申请截止": "deadline",
};
const fields = {};
for (const label of Array.from(root.querySelectorAll("dt, [data-field-label], .field-label, .info-label, .detail-label")).slice(0, 100)) {
    if (!visible(label)) continue;
    const key = labels[reading(label, 40).replace(/[：:]$/, "")];
    if (key && !fields[key]) fields[key] = reading(label.nextElementSibling, 300);
}
for (const line of reading(root, 8000).split("\n")) {
    const match = line.match(/^(.{1,16}?)[：:]\s*(.{1,280})$/u);
    const key = match && labels[match[1].trim()];
    if (key && !fields[key]) fields[key] = match[2].trim();
}
const fixed = {
    company: first(root, ["[data-job-company]", "[itemprop=hiringOrganization] [itemprop=name]", ".job-company .company-name", ".company-name", ".companyName"]) || fields.company || first(document, ["header .company-name", "header [data-job-company]"]) || "",
    title: first(root, ["[data-job-title]", ".position-title", ".job-title", ".jobTitle", "h1"]) || fields.title || "",
    city: first(root, ["[data-job-city]", "[itemprop=addressLocality]", ".job-location", ".position-city", ".work-place"]) || fields.city || "",
    id: first(root, ["[data-job-id-label]"]) || fields.id || root.getAttribute("data-job-id")?.slice(0, 150) || "",
    type: first(root, ["[data-job-type]", ".recruit-type", ".job-type"]) || fields.type || "",
    graduation: first(root, ["[data-job-graduation]"]) || fields.graduation || "",
    deadline: first(root, ["[data-job-deadline]", "time[itemprop=validThrough]"]) || fields.deadline || "",
    jd: first(root, ["[data-job-description]", "[itemprop=description]", ".job-description", ".job-desc", ".position-description", ".jobDuty", ".position-content"], 26000),
};
if (!fixed.jd) {
    const parts = [];
    for (const heading of root.querySelectorAll("h2, h3, h4, [role=heading]")) {
        const title = reading(heading, 36);
        if (!/^(?:职位描述|岗位描述|工作内容|岗位职责|职位职责|工作职责|任职要求|职位要求|岗位要求|资格要求|职位资格)[：:]?$/u.test(title)) continue;
        const next = heading.nextElementSibling;
        if (!next || next.matches("h1,h2,h3,h4,button,form")) continue;
        const value = reading(next, 13000);
        if (value) parts.push(title + "\n" + value);
    }
    fixed.jd = parts.join("\n\n").slice(0, 26000);
}
const json_ld = Array.from(document.querySelectorAll("script[type='application/ld+json']")).slice(0, 24)
    .map(node => node.textContent.trim()).filter(text => text.length > 0 && text.length <= 96000);
const navigation = performance.getEntriesByType("navigation")[0];
return {
    ats, fixed, json_ld,
    document_title: (document.title ?? "").slice(0, 500),
    status_text: first(document, ["[data-job-status]", ".job-status", ".position-status", ".job-closed", ".error-page", "main h1", "body > h1"], 300),
    http_status: Number.isInteger(navigation?.responseStatus) ? navigation.responseStatus : 0,
    text: (reading(root) + (root === document.body || root.contains(document.querySelector("header")) ?
        "" : "\n" + reading(document.querySelector("header"), 1200))).trim().slice(0, 36000),
};
