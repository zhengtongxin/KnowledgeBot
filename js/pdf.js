// PDF text extraction with pdf.js (vendored under /vendor/pdfjs, Apache-2.0). The library is
// 1.7MB, so it is imported only when a PDF is actually uploaded. Everything runs in this
// browser: the file is never sent anywhere.
const PDF_MAX_PAGES = 2000;

async function extractPdfText(file, options = {}) {
  const maxChars = Number.isFinite(options.maxChars) ? options.maxChars : 200000;
  let pdfjs;
  try {
    pdfjs = await import("/vendor/pdfjs/pdf.min.js");
  } catch {
    throw new Error("PDF reading could not start in this browser (it needs a recent version)");
  }
  pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.js";
  let pdf;
  try {
    pdf = await pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      // The page's CSP forbids eval; pdf.js has a slower path that does not need it.
      isEvalSupported: false,
      // Character maps for Chinese, Japanese and Korean PDFs.
      cMapUrl: "/vendor/pdfjs/cmaps/",
      cMapPacked: true,
      disableFontFace: true,
      useSystemFonts: false
    }).promise;
  } catch (error) {
    if (error?.name === "PasswordException") throw new Error("This PDF is password-protected");
    throw new Error("This file could not be read as a PDF");
  }
  const parts = [];
  let length = 0;
  let truncated = false;
  try {
    const pages = Math.min(pdf.numPages, PDF_MAX_PAGES);
    for (let number = 1; number <= pages; number += 1) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const text = pdfPageText(content.items);
      page.cleanup();
      if (!text) continue;
      parts.push(text);
      length += text.length + 2;
      if (length >= maxChars) {
        truncated = number < pdf.numPages;
        break;
      }
    }
    return { text: parts.join("\n\n").slice(0, maxChars), pages: pdf.numPages, truncated: truncated || length > maxChars };
  } finally {
    pdf.destroy().catch(() => {});
  }
}

// Rebuild paragraphs from positioned text runs. PDF text is stored line by line, so a
// sentence that wraps would otherwise be cut in two: lines of the same size on consecutive
// baselines are joined, a change of text size (a heading) keeps its line break, and a larger
// vertical gap starts a new paragraph.
function pdfPageText(items) {
  const cjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
  let text = "";
  let lastY = null;
  let lastHeight = 0;
  for (const item of items) {
    if (typeof item.str !== "string" || !item.str) continue;
    const y = item.transform ? item.transform[5] : null;
    const height = item.height || lastHeight || 10;
    if (lastY !== null && y !== null && item.str.trim()) {
      const gap = Math.abs(lastY - y);
      const sameSize = Math.abs(height - lastHeight) <= Math.max(height, lastHeight) * 0.1;
      const trimmed = text.replace(/[ \t]+$/, "");
      if (gap > Math.max(height, lastHeight) * 1.6) text = `${trimmed}\n\n`;
      else if (gap > Math.max(height, lastHeight) * 0.5) {
        if (!sameSize) text = `${trimmed}\n`;
        else if (trimmed.endsWith("-") && /[a-z]$/i.test(trimmed.slice(0, -1))) text = trimmed.slice(0, -1);
        else text = cjk.test(trimmed.slice(-1)) && cjk.test(item.str.trimStart()[0] || "") ? trimmed : `${trimmed} `;
      }
    }
    text += item.str;
    if (y !== null && item.str.trim()) {
      lastY = y;
      lastHeight = height;
    }
  }
  // NFKC folds ligatures (ﬁ -> fi) and the compatibility forms some PDF fonts map Chinese
  // characters to (⼗ -> 十), so the text matches what a person would type.
  return text.normalize("NFKC").replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}
