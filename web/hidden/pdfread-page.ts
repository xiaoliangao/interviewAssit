// 隐藏页面的入口：Go 经 HiddenPages.Eval 调 window.readResumePDF(base64)，拿回 PDFReadback。
import { GlobalWorkerOptions, readPDF } from "../../pagescripts/pdfread";

GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.mjs", import.meta.url).href;

declare global {
  interface Window {
    readResumePDF: (base64: string) => Promise<unknown>;
  }
}

window.readResumePDF = async (base64: string) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return readPDF(bytes);
};
