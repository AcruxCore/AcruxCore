import { dirname, join } from 'node:path';
import { definePDFJSModule, extractText as extractPdfText, getDocumentProxy } from 'unpdf';
import { docxHtmlToText } from './docx-html-to-text';
import { docxToHtml } from './docx-to-html';

/**
 * Most pages read from one PDF. pdf.js trusts the page tree's `/Count`, and unpdf asks for every
 * page at once, so a 681-byte PDF that claims a million pages used gigabytes before failing.
 */
export const MAX_PDF_PAGES = 5000;

/** The binary formats parsed in a runner process; plain text needs no parsing. */
export type DocumentFormat = 'pdf' | 'docx';

let pdfjsReady: Promise<void> | null = null;

/**
 * Points unpdf at its bundled PDF.js through `require` instead of its default dynamic
 * `import()`. The file is ESM; Node 22 loads it through `require(esm)`, and so does Jest
 * (which transforms it), while Jest cannot run a dynamic `import()` at all.
 */
function loadPdfjs(): Promise<void> {
  pdfjsReady ??= definePDFJSModule(async () => require(join(dirname(require.resolve('unpdf')), 'pdfjs.mjs')));
  return pdfjsReady;
}

/**
 * Reads the text of a PDF or Word file in the calling process, with no limit on time or memory.
 * Only the pooled runner calls it (`document-job.ts`), so that a file which unpacks to an
 * enormous size is stopped by the runner's ceiling instead of taking down the API or worker.
 *
 * @param format - `pdf` or `docx`.
 * @param buf - The file's bytes.
 * @returns The text; empty for a scanned PDF with no text layer. A Word document keeps its
 *   headings as Markdown (`#` to `######`), lists as `- `/`1. ` lines and tables as ` | ` rows.
 * @throws {Error} When the file cannot be parsed, or a PDF has more than {@link MAX_PDF_PAGES} pages.
 */
export async function parseDocumentText(format: DocumentFormat, buf: Buffer): Promise<string> {
  if (format === 'docx') return docxHtmlToText(await docxToHtml(buf));
  await loadPdfjs();
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  try {
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new Error(`it has ${pdf.numPages} pages; at most ${MAX_PDF_PAGES} can be read`);
    }
    const { text } = await extractPdfText(pdf, { mergePages: true });
    return text;
  } finally {
    await pdf.loadingTask.destroy();
  }
}
