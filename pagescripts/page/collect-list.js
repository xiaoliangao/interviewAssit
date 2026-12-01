const rules = args.rules ?? [];
const list = [];
const offset = args.offset ?? 0;
let more = false;
for (const rule of rules) {
    const items = [];
    let elements;
    try {
        elements = document.querySelectorAll(rule.selector);
    } catch {
        list.push([]);
        continue;
    }
    more ||= elements.length > offset + 300;
    for (const link of Array.from(elements).slice(offset, offset + 300)) {
        if (link.localName !== "a" || !visible(link) || link.closest("nav, footer, form, [role=navigation]")) continue;
        const title = cut(safeText(link), 300);
        if (title && link.hasAttribute("href")) items.push({title, href: link.href.slice(0, 4096)});
    }
    list.push(items);
}
return {list, more};
