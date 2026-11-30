import {
  AnnotationMode,
  AnnotationType,
  getDocument,
  OPS,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";

export { GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";

export type Rect = [left: number, top: number, right: number, bottom: number];
export type CVLink = { uri: string; rect: Rect };

type TextRun = { text: string; x: number; y: number; width: number; height: number };
type Font = { name: string; embedded: boolean };
type Page = {
  width: number;
  height: number;
  text: string;
  baselines: number[];
  textRuns: TextRun[];
  links: CVLink[];
};
export type PDFReadback = {
  pageCount: number;
  pages: Page[];
  fonts: Font[];
  fontsEmbedded: boolean;
  missingGlyphs: string[];
};

function sameLine(a: Rect, b: Rect): boolean {
  const shorter = Math.min(a[3] - a[1], b[3] - b[1]);
  const centers = Math.abs((a[1] + a[3] - b[1] - b[3]) / 2);
  return centers <= Math.max(1, shorter * 0.35);
}

export function mergeLinkRects(rects: CVLink[]): CVLink[] {
  const groups = new Map<string, CVLink[]>();
  for (const link of rects) {
    const group = groups.get(link.uri) ?? [];
    group.push(link);
    groups.set(link.uri, group);
  }

  const merged: CVLink[] = [];
  for (const [uri, group] of groups) {
    const lines: Rect[][] = [];
    for (const { rect } of group) {
      const line = lines.find(([anchor]) => anchor && sameLine(anchor, rect));
      if (line) line.push(rect);
      else lines.push([rect]);
    }
    for (const line of lines) {
      line.sort((a, b) => a[0] - b[0]);
      let box: Rect | undefined;
      for (const rect of line) {
        if (box && rect[0] <= box[2] + 2) {
          box = [box[0], Math.min(box[1], rect[1]), Math.max(box[2], rect[2]), Math.max(box[3], rect[3])];
        } else {
          if (box) merged.push({ uri, rect: box });
          box = rect;
        }
      }
      if (box) merged.push({ uri, rect: box });
    }
  }
  return merged.sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
}

const cvURL = /^cv:\/\/(?:item\/[^/]+\/\d+|claim\/[^/]+)$/;

function linksInPage(page: PDFPageProxy, annotations: {
  annotationType?: number; url?: string; unsafeUrl?: string; rect?: number[];
}[]): CVLink[] {
  const viewport = page.getViewport({ scale: 1 });
  const links: CVLink[] = [];
  for (const annotation of annotations) {
    const uri = annotation.unsafeUrl ?? annotation.url ?? "";
    if (annotation.annotationType !== AnnotationType.LINK || !cvURL.test(uri)) continue;
    if (annotation.rect?.length !== 4 || !annotation.rect.every(Number.isFinite)) continue;
    const [left, bottom, right, top] = annotation.rect as Rect;
    const [x0, y0] = viewport.convertToViewportPoint(left, bottom) as [number, number];
    const [x1, y1] = viewport.convertToViewportPoint(right, top) as [number, number];
    links.push({
      uri,
      rect: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)],
    });
  }
  return mergeLinkRects(links);
}

async function inspectOperators(page: PDFPageProxy, fonts: Map<string, Font>, missingGlyphs: Set<string>) {
  const ops = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  for (const [index, op] of ops.fnArray.entries()) {
    if (op === OPS.setFont) {
      const id: string = ops.argsArray[index][0];
      if (fonts.has(id)) continue;
      // pdf.js 解析运算符时异步接收字体；保留字体数据可区别真正嵌入与系统替代。
      const pdfFont = await new Promise<{
        name?: string; data?: Uint8Array; missingFile?: boolean;
      }>((resolve, reject) => page.commonObjs.get(id, resolve, reject));
      fonts.set(id, {
        name: pdfFont.name ?? id,
        embedded: pdfFont.missingFile === false && !!pdfFont.data?.length,
      });
    } else if (op === OPS.showText || op === OPS.showSpacedText) {
      const glyphs: Array<number | { unicode: string; isInFont: boolean; originalCharCode?: number }> =
        ops.argsArray[index][0];
      for (const glyph of glyphs) {
        if (typeof glyph === "number" || !glyph.unicode || /^\s+$/u.test(glyph.unicode)) continue;
        if (!glyph.isInFont || glyph.originalCharCode === 0) missingGlyphs.add(glyph.unicode);
      }
    }
  }
}

export async function inspectPDF(document: PDFDocumentProxy): Promise<PDFReadback> {
  const pages: Page[] = [];
  const fonts = new Map<string, Font>();
  const missingGlyphs = new Set<string>();
  for (let i = 1; i <= document.numPages; i++) {
    const page = await document.getPage(i);
    const viewport = page.getViewport({ scale: 1 });
    const [content, annotations] = await Promise.all([
      page.getTextContent({ disableNormalization: true }),
      page.getAnnotations({ intent: "display" }),
      inspectOperators(page, fonts, missingGlyphs),
    ]);

    let text = "";
    const textRuns: TextRun[] = [];
    for (const item of content.items) {
      if (!("str" in item)) continue;
      text += item.str + (item.hasEOL ? "\n" : "");
      if (!item.str.trim()) continue;
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]) as [number, number];
      textRuns.push({ text: item.str, x, y, width: item.width, height: item.height });
    }

    const baselines: number[] = [];
    for (const y of textRuns.map(run => run.y).sort((a, b) => a - b)) {
      if (baselines.length === 0 || y - baselines[baselines.length - 1]! > 1.25) baselines.push(y);
    }

    pages.push({
      width: viewport.width,
      height: viewport.height,
      text,
      baselines,
      textRuns,
      links: linksInPage(page, annotations),
    });
    page.cleanup();
  }
  return {
    pageCount: pages.length,
    pages,
    fonts: [...fonts.values()],
    fontsEmbedded: fonts.size > 0 && [...fonts.values()].every(font => font.embedded),
    missingGlyphs: [...missingGlyphs],
  };
}

export async function readPDF(pdf: Uint8Array): Promise<PDFReadback> {
  const task = getDocument({
    data: new Uint8Array(pdf),
    fontExtraProperties: true,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: true,
    verbosity: 0,
  });
  try {
    return await inspectPDF(await task.promise);
  } finally {
    await task.destroy();
  }
}
