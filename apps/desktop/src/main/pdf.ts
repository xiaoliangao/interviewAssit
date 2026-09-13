import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserWindow } from 'electron';
import type { PdfResult } from '@assit/core';

/**
 * 用 Electron 自带的 Chromium 出 PDF（DESIGN §5.6）。
 *
 * 之前只有一条路：拼 `/Applications/Google Chrome.app/...` 去拉系统 Chrome。
 * 在开发机上没问题，**打包给一台没装 Chrome 的机器就出不了 PDF** ——
 * 而那是整条主链路的最后一步：简历生成到最后一步告诉你「没找到 Chrome」，
 * 等于这个应用的核心功能取决于用户装没装另一个浏览器。
 *
 * Electron 本身就带着一个 Chromium。用它。
 *
 * 几个不显然的点：
 *
 * - **走临时文件 + `loadFile`，不走 `data:` URL。** data: URL 有长度上限，
 *   而且相对路径资源会失效 —— 简历模板里将来会有图片和字体。
 * - **`javascript: false`。** 这个窗口只用来排版一份我们自己生成的 HTML，
 *   不需要脚本；关掉它就少一整类风险。
 * - **窗口一定要销毁。** 忘了销毁的隐藏窗口会一直占着进程，
 *   生成十次简历就是十个看不见的 Chromium。
 */
export async function printToPdf(html: string, outPdf: string): Promise<PdfResult> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assit-pdf-'));
  const htmlFile = path.join(tmp, 'resume.html');
  fs.writeFileSync(htmlFile, html, 'utf8');
  fs.mkdirSync(path.dirname(outPdf), { recursive: true });

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      javascript: false,
      images: true,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  try {
    await win.loadFile(htmlFile);
    const buf = await win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      // 页边距交给 CSS：模板里已经写了 @page 和 padding，
      // 这里再加一层会变成双重边距
      margins: { marginType: 'none' },
    });
    fs.writeFileSync(outPdf, buf);
    return { ok: true, pdfPath: outPdf };
  } catch (e) {
    return { ok: false, reason: `printToPDF 失败：${(e as Error).message}` };
  } finally {
    win.destroy();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
