// bun pagescripts/build-readability.ts
import { readFile, writeFile } from "node:fs/promises";

const path = import.meta.resolve("@mozilla/readability/Readability.js");
const original = await readFile(new URL(path), "utf8");
const constructor = "function Readability(doc, options) {";
const prototype = "Readability.prototype = {";
const moduleExport = 'if (typeof module === "object") {';
if (![constructor, prototype, moduleExport].every(marker => original.includes(marker))) {
    throw new Error("Readability 的结构已变，需要检查页面脚本生成");
}
const library = (original.split(moduleExport)[0] ?? "")
    .replace(constructor, constructor + "\n  Object.assign(this, readabilityMethods);")
    .replace(prototype, "const readabilityMethods = {")
    .replace("// Fetch children again", "// Read children again");
const wrapper = `
const copy = document.cloneNode(true);
for (const node of copy.querySelectorAll("script, noscript, template, iframe, input, textarea, select, [contenteditable], [hidden], [aria-hidden=true]")) {
    node.remove();
}
const article = new Readability(copy, {maxElemsToParse: 60000, disableJSONLD: true}).parse();
return {
    title: (article?.title ?? "").trim().slice(0, 500),
    text: (article?.textContent ?? "").trim().slice(0, 45000),
};
`;
await writeFile(new URL("./page/collect-article.js", import.meta.url),
    "// 由 build-readability.ts 从 @mozilla/readability 生成。\n" + library + wrapper);
