const input = document.querySelector(data.selector);
if (!(input instanceof HTMLInputElement) || input.type !== "file" || input.disabled) {
    throw new Error("找不到可用的文件框");
}
const bytes = Uint8Array.from(atob(data.base64), char => char.charCodeAt(0));
const transfer = new DataTransfer();
transfer.items.add(new File([bytes], data.name, {type: "application/pdf"}));
input.files = transfer.files;
input.dispatchEvent(new Event("input", {bubbles: true}));
input.dispatchEvent(new Event("change", {bubbles: true}));
return {name: input.files[0].name, size: input.files[0].size};
