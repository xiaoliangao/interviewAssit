import { createInterface } from "node:readline";
import { createContext, runInContext } from "node:vm";
import { Window } from "happy-dom";

let address = process.argv[2];
let world: ReturnType<typeof createContext>;
let window: Window;
let submission: { url: string; method: string } | undefined;
let submits = 0;

async function load(url: string, method = "GET") {
    const response = await fetch(url, { method });
    if (!response.ok) throw Error("读取网申夹具失败");
    await window?.happyDOM.close();
    address = response.url;
    window = new Window({ url: address, settings: { disableJavaScriptEvaluation: true } });
    const { document } = window;
    window.HTMLElement.prototype.getClientRects = function () {
        return this.closest("[hidden]") ? [] : [this.getBoundingClientRect()] as never;
    };
    document.write(await response.text());
    document.addEventListener("submit", event => {
        event.preventDefault();
        const form = event.target as unknown as HTMLFormElement;
        submission = { url: form.action, method: form.method };
    });
    const globals = Object.fromEntries([
        "HTMLElement", "HTMLInputElement", "HTMLButtonElement", "HTMLAnchorElement",
        "HTMLLabelElement", "HTMLFieldSetElement", "HTMLFormElement", "HTMLSelectElement",
        "HTMLTextAreaElement", "Event", "InputEvent", "Node", "NodeFilter", "DataTransfer", "File",
    ].map(name => [name, Reflect.get(window, name)]));
    world = createContext({
        ...globals, window, document, location: window.location, URL, URLSearchParams, setTimeout,
        clearTimeout, performance, getComputedStyle: window.getComputedStyle.bind(window),
    });
}

for await (const line of createInterface({ input: process.stdin })) {
    try {
        const request = JSON.parse(line);
        let result = true;
        if (request.url) {
            await load(request.url);
        } else {
            const evaluate = runInContext("(async (input) => {\n" + request.script + "\n})", world);
            result = await evaluate(request.input);
            if (submission) {
                submits++;
                const { url, method } = submission;
                submission = undefined;
                await load(url, method.toUpperCase());
            }
        }
        console.log(JSON.stringify({ url: address, result, submits }));
    } catch (err) {
        console.log(JSON.stringify({ error: String(err) }));
    }
}
await window?.happyDOM.close();
