const form = document.querySelector("main");
return {
    count: Number(form?.dataset.clicks ?? 0),
    safe: Number(form?.dataset.safe ?? 0),
    size: Number(form?.dataset.pdfSize ?? 0),
    pdf: form?.dataset.pdfType === "application/pdf" && form?.dataset.pdfHeader === "%PDF-",
    observed: form?.dataset.observed === "yes",
    isolated: typeof globalThis.__cvPageTools === "object"
};
