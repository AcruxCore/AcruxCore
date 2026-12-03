import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import JSZip from 'jszip';
import { SaxesParser, type SaxesTagPlain } from 'saxes';
import { SqlError } from './sql-errors';
import type { XlsxJob, XlsxResult } from './sql-ipc';
import { redactScratchPaths } from './scratch-duckdb';

/** Largest CSV one sheet may produce (the per-file limit of a tables base), in bytes. */
const MAX_SHEET_BYTES = 10 * 1024 * 1024;

/** Largest total CSV one workbook may produce (the per-base limit), in bytes. */
const MAX_BOOK_BYTES = 50 * 1024 * 1024;

/** Characters buffered before a write to disk. */
const FLUSH_CHARS = 1024 * 1024;

/** Built-in number formats that are dates or times (ECMA-376 18.8.30). */
const BUILTIN_DATE_FORMATS: ReadonlySet<number> = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

/** One sheet of the workbook: its name and the path of its XML part in the zip. */
type SheetPart = { name: string; path: string };

/** What the sheets need from the rest of the workbook. */
type BookParts = {
  zip: JSZip;
  sheets: SheetPart[];
  /** The shared-string table. */
  strings: string[];
  /** Per cell style index: true when its number format is a date or time. */
  dateStyles: boolean[];
  /** True when serial dates count from 1904 (old Mac workbooks). */
  date1904: boolean;
};

/** An optional namespace prefix (`x:`) before an element name, which SpreadsheetML writers may use. */
const NS = '(?:[\\w.-]+:)?';

/** An element name without its namespace prefix. */
function localName(name: string): string {
  return name.slice(name.indexOf(':') + 1);
}

/** XML text with entities decoded. */
function unescapeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** One attribute of an XML tag's text, decoded, or undefined. */
function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return m ? unescapeXml(m[1] ?? m[2]) : undefined;
}

/** True when a custom number format code shows a date or time (a d, m, y, h or s outside quotes and brackets). */
function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
  return /[dmyhs]/i.test(bare);
}

/** The visible text of every `<si>` entry of `xl/sharedStrings.xml`, in order. */
function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  for (const [, body] of xml.matchAll(new RegExp(`<${NS}si\\b[^>]*?(?:/>|>([\\s\\S]*?)</${NS}si>)`, 'g'))) {
    const visible = (body ?? '').replace(new RegExp(`<${NS}rPh\\b[\\s\\S]*?</${NS}rPh>`, 'g'), '');
    let text = '';
    for (const [, t] of visible.matchAll(new RegExp(`<${NS}t\\b[^>]*?(?:/>|>([\\s\\S]*?)</${NS}t>)`, 'g'))) text += unescapeXml(t ?? '');
    strings.push(text);
  }
  return strings;
}

/** For each cell style (`<xf>` in `cellXfs`), whether it formats a number as a date. */
function parseDateStyles(xml: string): boolean[] {
  const custom = new Map<number, string>();
  for (const [tag] of xml.matchAll(new RegExp(`<${NS}numFmt\\b[^>]*>`, 'g'))) {
    const id = attr(tag, 'numFmtId');
    const code = attr(tag, 'formatCode');
    if (id !== undefined && code !== undefined) custom.set(Number(id), code);
  }
  const section = new RegExp(`<${NS}cellXfs\\b[^>]*>([\\s\\S]*?)</${NS}cellXfs>`).exec(xml)?.[1] ?? '';
  const styles: boolean[] = [];
  for (const [tag] of section.matchAll(new RegExp(`<${NS}xf\\b[^>]*>`, 'g'))) {
    const id = Number(attr(tag, 'numFmtId') ?? 0);
    styles.push(BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!)));
  }
  return styles;
}

/**
 * Reads the small parts every sheet depends on: sheet names, tab order and part paths
 * (`xl/workbook.xml` and its relationships), the shared-string table and the date styles.
 * Only these parts are unpacked in full; sheets are streamed.
 */
async function readParts(file: string): Promise<BookParts> {
  const zip = await JSZip.loadAsync(await readFile(file));
  const text = async (path: string): Promise<string> => (await zip.file(path)?.async('string')) ?? '';
  const book = await text('xl/workbook.xml');
  const rels = await text('xl/_rels/workbook.xml.rels');
  const target = new Map<string, string>();
  for (const [tag] of rels.matchAll(new RegExp(`<${NS}Relationship\\b[^>]*>`, 'g'))) {
    const id = attr(tag, 'Id');
    const to = attr(tag, 'Target');
    if (id !== undefined && to !== undefined) target.set(id, to.startsWith('/') ? to.slice(1) : `xl/${to}`);
  }
  const sheets: SheetPart[] = [];
  for (const [tag] of book.matchAll(new RegExp(`<${NS}sheet\\b[^>]*>`, 'g'))) {
    const path = target.get(attr(tag, '[\\w.-]+:id') ?? '');
    if (path !== undefined && zip.file(path)) sheets.push({ name: attr(tag, 'name') ?? `Sheet${sheets.length + 1}`, path });
  }
  if (sheets.length === 0 && book === '') throw new Error('There is no workbook in this file.');
  return {
    zip,
    sheets,
    strings: parseSharedStrings(await text('xl/sharedStrings.xml')),
    dateStyles: parseDateStyles(await text('xl/styles.xml')),
    date1904: new RegExp(`<${NS}workbookPr\\b[^>]*date1904\\s*=\\s*["'](1|true)["']`, 'i').test(book),
  };
}

/** A serial date as ISO text: `2024-01-02` at midnight, a full UTC timestamp otherwise. */
function serialToIso(serial: number, date1904: boolean): string {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  // Whole seconds: a serial is a float, and 14:30 must not read as 14:29:59.999.
  const date = new Date(epoch + Math.round(serial * 86400) * 1000);
  if (Number.isNaN(date.getTime())) return String(serial);
  const iso = date.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
}

/** An ISO date text (`t="d"` cells) as `2024-01-02` at midnight, unchanged otherwise. */
function isoText(text: string): string {
  return /^\d{4}-\d{2}-\d{2}T00:00:00(\.0+)?Z?$/.test(text) ? text.slice(0, 10) : text;
}

/** 0-based column index of a cell reference such as `AB12`. */
function columnOf(ref: string): number {
  let col = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0);
    if (code < 65 || code > 90) break;
    col = col * 26 + (code - 64);
  }
  return col - 1;
}

/**
 * Streams one sheet's XML and calls `onRow` with each row's non-empty cells as
 * `[column (0-based), text]`. Cell text: shared strings and inline strings as written, a
 * formula as its cached value, a date-formatted number as ISO text, booleans as true/false,
 * errors as nothing. A merged range holds its value in the first cell only in the file, so it
 * arrives that way.
 *
 * @param flush - Awaited after every chunk, so the caller can write what `onRow` collected.
 */
async function readSheet(
  parts: BookParts,
  sheet: SheetPart,
  onRow: (cells: Array<[number, string]>) => void,
  flush: () => Promise<void>,
): Promise<void> {
  const parser = new SaxesParser();
  let row: Array<[number, string]> = [];
  let col = -1;
  let type = '';
  let style = -1;
  let value = '';
  let inValue = false;
  let inInline = false;
  let inText = false;
  let inPhonetic = false;
  let inline = '';

  parser.on('opentag', (tag: SaxesTagPlain) => {
    switch (localName(tag.name)) {
      case 'row':
        row = [];
        col = -1;
        break;
      case 'c': {
        const ref = tag.attributes.r;
        col = ref ? columnOf(ref) : col + 1;
        type = tag.attributes.t ?? '';
        style = tag.attributes.s === undefined ? -1 : Number(tag.attributes.s);
        value = '';
        inline = '';
        break;
      }
      case 'v':
        inValue = true;
        break;
      case 'is':
        inInline = true;
        break;
      case 'rPh':
        inPhonetic = true;
        break;
      case 't':
        inText = inInline && !inPhonetic;
        break;
    }
  });
  parser.on('text', (chunk) => {
    if (inValue) value += chunk;
    else if (inText) inline += chunk;
  });
  parser.on('closetag', (tag: SaxesTagPlain) => {
    switch (localName(tag.name)) {
      case 'v':
        inValue = false;
        break;
      case 'is':
        inInline = false;
        break;
      case 'rPh':
        inPhonetic = false;
        break;
      case 't':
        inText = false;
        break;
      case 'c': {
        const text = cellText(parts, type, style, value, inline);
        if (text !== '' && col >= 0) row.push([col, text]);
        break;
      }
      case 'row':
        onRow(row);
        break;
    }
  });

  // jszip's stream is an old-style one; a PassThrough makes it async-iterable.
  const stream = parts.zip.file(sheet.path)!.nodeStream().pipe(new PassThrough());
  // Decode as a stream: a character cut by a chunk boundary is completed by the next chunk.
  stream.setEncoding('utf8');
  for await (const chunk of stream) {
    parser.write(chunk as string);
    await flush();
  }
  parser.close();
}

/** The text of one cell from its type, style and raw `<v>` / inline text; '' for an empty one. */
function cellText(parts: BookParts, type: string, style: number, value: string, inline: string): string {
  switch (type) {
    case 's':
      return parts.strings[Number(value)] ?? '';
    case 'inlineStr':
      return inline;
    case 'str':
      return value;
    case 'b':
      return value === '1' || value === 'true' ? 'true' : value === '' ? '' : 'false';
    case 'e':
      return '';
    case 'd':
      return isoText(value);
    default: {
      if (value.trim() === '') return '';
      const n = Number(value);
      if (Number.isNaN(n)) return value;
      // The raw text, not String(n): a 21-digit value must keep its digits.
      return parts.dateStyles[style] ? serialToIso(n, parts.date1904) : value.trim();
    }
  }
}

/** One CSV field, quoted when it holds a comma, quote, line break or edge whitespace. */
function csvField(text: string): string {
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The error for a sheet or workbook whose CSV passes the size caps. */
function tooLarge(sheet: string): SqlError {
  return new SqlError('KB_TABLES_LIMIT', `Sheet "${sheet}" is too large: a table is at most 10 MB as CSV, a base at most 50 MB.`);
}

/**
 * Child side of {@link xlsxToCsvs}: streams each sheet's XML twice and writes one CSV per
 * non-empty sheet into the job folder, the first non-empty row being the header. The first
 * pass finds each sheet's widest column, the second writes every row padded to that width, so
 * every line has the same number of fields. Dates become ISO text (`2024-01-02`, or a full
 * timestamp when the cell has a time), a formula becomes its cached result, a merged range
 * keeps its value in the first cell only, and a sheet with no values is skipped. Rows are
 * separated by CRLF. Sheets come out in tab order; at most `job.maxSheets` are written.
 *
 * The workbook is read with a small parser of our own (the sheet parts are streamed out of the
 * zip), not exceljs's reader, which loses sheets and shared strings for some zip layouts. Only
 * the shared strings, styles and workbook parts are unpacked in full, so memory stays flat in
 * the row count; a sheet over 10 MB of CSV, or a workbook over 50 MB, is refused.
 *
 * @param job - The xlsx job; the workbook is `job.file` in `job.dir`.
 * @returns Each sheet's name and its CSV file in the job folder.
 * @throws {SqlError} 400 `CSV_UNREADABLE` when the file is not a readable workbook; 400
 *   `KB_TABLES_LIMIT` when a CSV would pass the size caps.
 */
export async function runXlsxJob(job: XlsxJob): Promise<XlsxResult> {
  try {
    const parts = await readParts(job.file);
    const written: XlsxResult = [];
    let total = 0;
    for (const sheet of parts.sheets) {
      let width = 0;
      await readSheet(
        parts,
        sheet,
        (cells) => {
          for (const [col] of cells) width = Math.max(width, col + 1);
        },
        async () => undefined,
      );
      if (width === 0) continue;

      const file = join(job.dir, `sheet-${written.length}.csv`);
      const handle = await open(file, 'w');
      let pending = '';
      let bytes = 0;
      const flush = async (force: boolean): Promise<void> => {
        if (pending.length < FLUSH_CHARS && !force) return;
        bytes += Buffer.byteLength(pending);
        if (bytes > MAX_SHEET_BYTES || total + bytes > MAX_BOOK_BYTES) throw tooLarge(sheet.name);
        await handle.write(pending);
        pending = '';
      };
      try {
        await readSheet(
          parts,
          sheet,
          (cells) => {
            if (cells.length === 0) return;
            const fields = new Array<string>(width).fill('');
            for (const [col, text] of cells) fields[col] = csvField(text);
            pending += `${fields.join(',')}\r\n`;
          },
          () => flush(false),
        );
        await flush(true);
      } finally {
        await handle.close();
      }
      total += bytes;
      written.push({ sheet: sheet.name, file });
      if (written.length >= job.maxSheets) break;
    }
    return written;
  } catch (err) {
    if (err instanceof SqlError) throw err;
    const reason = redactScratchPaths(err instanceof Error ? err.message : String(err), job.dir, new Map([[job.file, 'the file']]));
    throw new SqlError('CSV_UNREADABLE', `The Excel file could not be read: ${reason}`);
  }
}
