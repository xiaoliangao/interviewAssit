const keep = new Set(("id class style type role name for placeholder title alt lang dir hidden disabled readonly required multiple " +
    "tabindex autocomplete accept inputmode pattern min max step minlength maxlength cols rows width height rowspan colspan " +
    "open colspan scope method rel media aria-label aria-labelledby aria-describedby aria-controls aria-owns aria-required " +
    "aria-hidden aria-disabled aria-expanded aria-current aria-haspopup aria-autocomplete data-testid data-test " +
    "data-step data-step-label data-primary data-dropzone data-upload data-input data-file-input").split(" "));
let formValues = 0;
const maxNodes = 35000;
let nodes = 0;
function documentHTML(doc, depth) {
    const clean = doc.implementation.createHTMLDocument("");
    const copy = (source, target) => {
        if (++nodes > maxNodes) throw new Error("页面节点过多");
        if (source.nodeType === Node.TEXT_NODE) {
            target.appendChild(clean.createTextNode(source.nodeValue));
            return;
        }
        if (source.nodeType !== Node.ELEMENT_NODE) return;
        const tag = source.localName.toLowerCase();
        if (["script", "noscript", "meta", "base", "link", "object", "embed", "template"].includes(tag)) return;
        const el = clean.createElementNS(source.namespaceURI, source.localName);
        for (const attr of source.attributes) {
            if (keep.has(attr.name) || (attr.name === "value" && buttonInput(source))) el.setAttribute(attr.name, attr.value);
        }
        target.appendChild(el);
        if (tag === "iframe") {
            if (depth < 5) {
                try {
                    const nested = source.contentDocument;
                    if (nested?.documentElement) el.setAttribute("srcdoc", documentHTML(nested, depth + 1));
                } catch (error) {
                    if (error.name !== "SecurityError") throw error;
                }
            }
            el.setAttribute("sandbox", "");
            return;
        }
        const editable = source.hasAttribute("contenteditable") || source.isContentEditable ||
            source.matches("[role=textbox], [role=combobox]:not(input, select)");
        if (tag === "input" || tag === "textarea" || editable) {
            if ((!buttonInput(source) && source.value) || source.checked || (editable && trim(source.textContent))) formValues++;
            if (editable && source.hasAttribute("contenteditable")) {
                el.setAttribute("contenteditable", source.getAttribute("contenteditable"));
            }
            return;
        }
        if (tag === "select" && source.value) formValues++;
        for (const child of source.childNodes) copy(child, el);
    };
    const container = clean.createDocumentFragment();
    copy(doc.documentElement, container);
    const root = container.firstElementChild;
    const policy = clean.createElement("meta");
    policy.setAttribute("http-equiv", "Content-Security-Policy");
    policy.setAttribute("content", "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'");
    const encoding = clean.createElement("meta");
    encoding.setAttribute("charset", "utf-8");
    root.querySelector("head")?.prepend(encoding, policy);
    return "<!doctype html>\n" + root.outerHTML;
}
return {html: documentHTML(document, 0), formValues};
