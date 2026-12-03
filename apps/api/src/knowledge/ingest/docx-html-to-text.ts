const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Decodes the named entities mammoth emits and any numeric (`&#233;`, `&#xE9;`) one; unknown names stay as written. */
function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED_ENTITIES[name] ?? whole;
    const code = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const TOKEN = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>|<!--[\s\S]*?-->|([^<]+|<)/g;
const HEADING = /^h([1-6])$/;

/** Trims every line and drops the blank ones at the ends, keeping line breaks inside. */
function tidy(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .trim();
}

/** Same as {@link tidy} but on one line, for table cells and list items. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Turns the HTML mammoth produces for a Word document into plain text that keeps the
 * document's structure as Markdown: `h1`-`h6` become `#`-`######` headings, paragraphs are
 * separated by a blank line, list items start with `- ` (`1. ` in an ordered list, numbered
 * from 1 in each list, indented two spaces per nesting level), table rows join their cells
 * with ` | `, and `<br>` is a line break. Inline tags (`strong`, `em`, `a`, `sup`) keep their
 * text, images and every other tag are dropped, and entities are decoded.
 *
 * It reads mammoth's limited, well-formed output; it is not a general HTML parser.
 *
 * @param html - Output of mammoth's `convertToHtml`.
 * @returns The text; empty when the document has none.
 */
export function docxHtmlToText(html: string): string {
  const blocks: string[] = [];
  const lists: Array<{ ordered: boolean; n: number }> = [];
  let listLines: string[] | null = null;
  let tableLines: string[] | null = null;
  let row: string[] | null = null;
  let buf = '';
  let heading = 0;
  let itemPrefix: string | null = null;
  /** Prefix of each open item, so text after a nested list can continue the outer item. */
  const itemStack: string[] = [];
  let inCell = false;

  const emitItem = (): void => {
    if (itemPrefix !== null && oneLine(buf) !== '') listLines?.push(itemPrefix + oneLine(buf));
    itemPrefix = null;
    buf = '';
  };

  for (const m of html.matchAll(TOKEN)) {
    if (m[4] !== undefined) {
      buf += decodeEntities(m[4]);
      continue;
    }
    if (m[2] === undefined) continue;
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const level = HEADING.exec(tag)?.[1];
    if (level) {
      if (!closing) {
        heading = Number(level);
        buf = '';
      } else {
        const title = oneLine(buf);
        if (title !== '' && !inCell && itemPrefix === null) blocks.push(`${'#'.repeat(heading)} ${title}`);
        else if (title !== '') buf = title;
        heading = 0;
        if (!inCell && itemPrefix === null) buf = '';
      }
    } else if (tag === 'p') {
      if (inCell || itemPrefix !== null) {
        if (closing) buf += ' ';
      } else if (!closing) {
        buf = '';
      } else {
        const text = tidy(buf);
        if (text !== '') blocks.push(text);
        buf = '';
      }
    } else if (tag === 'br') {
      buf += '\n';
    } else if (tag === 'ul' || tag === 'ol') {
      if (!closing) {
        emitItem();
        if (lists.length === 0) listLines = [];
        lists.push({ ordered: tag === 'ol', n: 0 });
      } else {
        emitItem();
        lists.pop();
        // Text after the nested list inside the same <li> continues the outer item, as its own line.
        if (lists.length > 0 && itemStack.length > 0) itemPrefix = '  '.repeat(lists.length - 1) + '  ';
        if (lists.length === 0 && listLines) {
          if (listLines.length) blocks.push(listLines.join('\n'));
          listLines = null;
        }
      }
    } else if (tag === 'li') {
      if (!closing) {
        emitItem();
        const list = lists[lists.length - 1];
        if (list) {
          list.n += 1;
          itemPrefix = `${'  '.repeat(lists.length - 1)}${list.ordered ? `${list.n}. ` : '- '}`;
          itemStack.push(itemPrefix);
        }
      } else {
        emitItem();
        itemStack.pop();
      }
    } else if (tag === 'table') {
      if (!closing) tableLines = [];
      else {
        if (tableLines?.length) blocks.push(tableLines.join('\n'));
        tableLines = null;
      }
    } else if (tag === 'tr') {
      if (!closing) row = [];
      else {
        if (row?.some((c) => c !== '')) tableLines?.push(row.join(' | '));
        row = null;
      }
    } else if (tag === 'td' || tag === 'th') {
      if (!closing) {
        inCell = true;
        buf = '';
      } else {
        row?.push(oneLine(buf));
        inCell = false;
        buf = '';
      }
    }
    // Any other tag (strong, em, a, sup, img, ...) is dropped; its text stays in `buf`.
  }
  return blocks.join('\n\n');
}
