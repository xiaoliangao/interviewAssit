const counts = args.rules.map(rule => {
    if (!rule.selector) {
        let count = 0;
        for (const child of document.querySelectorAll("*")) {
            if (roleOf(child) === rule.role) count++;
        }
        return Math.min(count, 1000000);
    }
    try { return Math.min(document.querySelectorAll(rule.selector).length, 1000000); }
    catch { return -1; }
});
const outline = [];
const tags = new Set(("html head body main section article nav aside header footer div span p a h1 h2 h3 h4 h5 h6 " +
    "ul ol li dl dt dd table thead tbody tfoot tr td th form fieldset legend label input button select optgroup " +
    "option textarea iframe img svg video audio details summary dialog slot template").split(" "));
function walk(parent, depth) {
    if (!parent || depth > 5 || outline.length >= 72) return;
    const groups = new Map();
    for (const el of parent.children) {
        const tag = tags.has(el.localName) ? el.localName : "element";
        const role = roleOf(el);
        const layoutClass = args.classes?.find(name => el.classList.contains(name));
        const key = tag + " " + role + " " + (layoutClass ?? "");
        const group = groups.get(key);
        if (group) group.count++;
        else groups.set(key, {el, tag, role, layoutClass, count: 1});
    }
    for (const group of groups.values()) {
        if (outline.length >= 72) break;
        const {el, tag, role, layoutClass, count} = group;
        const node = {tag, role, count: Math.min(count, 1000000), depth};
        if (layoutClass) node.class = layoutClass;
        outline.push(node);
        walk(el, depth + 1);
    }
}
walk(document, 0);
return {counts, outline};
