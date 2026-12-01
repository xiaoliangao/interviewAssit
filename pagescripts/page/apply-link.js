if (args?.frame) {
    // A WebKit frame remains registered even when its embedding section is hidden.
    // Walk accessible ancestors, including nested same-origin frames.
    let view = window;
    while (view !== view.top) {
        let host;
        try { host = view.frameElement; } catch { break; }
        if (!host) break;
        if (!host.getClientRects().length) return {url: "", frame_visible: false};
        for (let node = host; node; node = node.parentElement) {
            const style = node.ownerDocument.defaultView.getComputedStyle(node);
            if (node.hidden || node.inert || node.getAttribute("aria-hidden") === "true" ||
                style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
                style.opacity === "0" || style.contentVisibility === "hidden") return {url: "", frame_visible: false};
        }
        view = view.parent;
    }
    return {url: "", frame_visible: true};
}
const absent = {url: "", frame_visible: true};
const entry = target();
const el = entry?.el;
if (!(el instanceof HTMLAnchorElement) || !visible(el) || disabled(el) ||
    !el.hasAttribute("href") || el.hasAttribute("download") || el.hasAttribute("ping") ||
    el.hasAttribute("onclick") || el.hasAttribute("data-method") || el.closest("form") ||
    (el.hasAttribute("target") && !["_self", "_blank"].includes(el.target))) return absent;
const href = el.getAttribute("href").trim();
if (!href || href[0] === "#") return absent;
const dest = new URL(el.href);
if (!["https:", "http:"].includes(dest.protocol) || dest.username || dest.password || dest.href.length > 4096) return absent;
return {url: dest.href, frame_visible: true};
