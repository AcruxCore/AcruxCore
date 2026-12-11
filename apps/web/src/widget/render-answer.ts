/**
 * Inline tokens: **bold**, `code`, [label](https://…), [label](mailto:name@host),
 * [label](tel:+15035550142) and bare http(s) URLs. A markdown link to any other scheme
 * (`javascript:`, `data:`) does not match, so it stays plain text. A mailto address may hold
 * no colon, and a tel: number only digits, dashes and a leading `+`, so no scheme can follow.
 */
const INLINE =
  /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\((?:https?:\/\/[^\s)]+|mailto:[^\s():@]+@[^\s():@]+|tel:\+?[\d-]+)\)|https?:\/\/[^\s<>"']+)/g;
/**
 * A fenced code block: a line starting with three backticks (and an optional language), up
 * to a line that is only three backticks, or to the end of the text while an answer is
 * still streaming in. Group 1 is the code.
 */
const FENCE = /^```[^\n]*\n([\s\S]*?)(?:\n```[ \t]*$|(?![\s\S]))/gm;
/** Punctuation that ends a sentence rather than a bare URL. */
const TRAILING = /[.,;:!?)\]]+$/;
/**
 * The row under a pipe table's header: cells of dashes, each with optional alignment colons
 * (`:---:`), split by `|`, with the outer pipes optional. Alignment is not rendered.
 */
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/**
 * Turns an agent's answer into DOM nodes for the widget.
 *
 * The answer comes from a model that may have read untrusted documents, so it is never
 * parsed as HTML: every piece of text goes in as a text node, and the only elements made
 * are `p`, `br`, `ul`/`ol`/`li`, `table`/`thead`/`tbody`/`tr`/`th`/`td`, `pre`, `strong`, `code`
 * and `a`. A link's `href` is http(s), opened in a new tab with `rel="noopener noreferrer"`, a
 * `mailto:` address or a `tel:` number.
 *
 * A fenced code block (three backticks) becomes one `pre` block that keeps its blank lines and
 * indentation; a fence still open at the end of the text runs to the end, so a streaming
 * answer shows its code as code. Outside fences, blocks are separated by blank lines. A block
 * whose lines all start with `- ` or `* ` is a
 * bulleted list; one whose lines all start with `1. ` style numbers is a numbered list; one
 * whose lines all hold a `|` and whose second line is a separator row (`|---|:---:|`) with as
 * many cells as the first is a table, its first line the header (see {@link table}); anything
 * else is a paragraph whose single line breaks are kept.
 *
 * @param text - The answer text.
 * @param doc - The document to create nodes in.
 * @returns A fragment holding the rendered blocks.
 */
export function renderAnswer(text: string, doc: Document): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const source = text.replace(/\r\n/g, '\n');
  let last = 0;
  for (const m of source.matchAll(FENCE)) {
    const at = m.index ?? 0;
    appendBlocks(doc, frag, source.slice(last, at));
    const pre = doc.createElement('pre');
    const code = doc.createElement('code');
    code.textContent = m[1] ?? '';
    pre.appendChild(code);
    frag.appendChild(pre);
    last = at + m[0].length;
  }
  appendBlocks(doc, frag, source.slice(last));
  return frag;
}

/**
 * Appends the paragraphs and lists of text that holds no code fence.
 *
 * @param doc - The document to create nodes in.
 * @param frag - Where the blocks go.
 * @param text - Text with `\n` line ends and no fenced code.
 */
function appendBlocks(doc: Document, frag: DocumentFragment, text: string): void {
  const blocks = text.split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    if (lines.length === 0) continue;
    if (isTable(lines)) {
      frag.appendChild(table(doc, lines));
    } else if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
      frag.appendChild(list(doc, 'ul', lines.map((l) => l.replace(/^\s*[-*]\s+/, ''))));
    } else if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
      frag.appendChild(list(doc, 'ol', lines.map((l) => l.replace(/^\s*\d+[.)]\s+/, ''))));
    } else {
      const p = doc.createElement('p');
      lines.forEach((line, i) => {
        if (i > 0) p.appendChild(doc.createElement('br'));
        appendInline(doc, p, line.replace(/^#{1,6}\s+/, ''));
      });
      frag.appendChild(p);
    }
  }
}

/**
 * Whether a block's lines form a GFM pipe table: at least a header and a separator row, every
 * line holding a `|`, and the separator having as many cells as the header (as GFM requires).
 *
 * @param lines - The block's non-blank lines.
 * @returns True when the block should render as a table.
 */
function isTable(lines: string[]): boolean {
  const [header, separator] = lines;
  if (header === undefined || separator === undefined) return false;
  if (!lines.every((l) => l.includes('|')) || !TABLE_SEPARATOR.test(separator)) return false;
  return splitRow(header).length === splitRow(separator).length;
}

/**
 * Splits a table row into trimmed cell texts, dropping the optional outer pipes. A `\|`
 * escape is not supported, so a pipe inside a cell starts a new cell.
 *
 * @param line - One row of a pipe table.
 * @returns The cell texts, left to right.
 */
function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/**
 * Builds a table from a block {@link isTable} accepted. The header row's cell count sets the
 * width: a shorter body row is padded with empty cells and a longer one is cut, as in GFM.
 *
 * @param doc - The document to create nodes in.
 * @param lines - The block's lines: header, separator, then body rows.
 * @returns A `table` with a `thead` row of `th` cells and, when there are body rows, a `tbody`.
 */
function table(doc: Document, lines: string[]): HTMLTableElement {
  const [header = '', , ...rows] = lines;
  const heads = splitRow(header);
  const el = doc.createElement('table');
  const thead = doc.createElement('thead');
  thead.appendChild(tableRow(doc, 'th', heads));
  el.appendChild(thead);
  if (rows.length > 0) {
    const tbody = doc.createElement('tbody');
    for (const row of rows) {
      const cells = splitRow(row).slice(0, heads.length);
      while (cells.length < heads.length) cells.push('');
      tbody.appendChild(tableRow(doc, 'td', cells));
    }
    el.appendChild(tbody);
  }
  return el;
}

function tableRow(doc: Document, tag: 'th' | 'td', cells: string[]): HTMLTableRowElement {
  const tr = doc.createElement('tr');
  for (const text of cells) {
    const cell = doc.createElement(tag);
    appendInline(doc, cell, text);
    tr.appendChild(cell);
  }
  return tr;
}

function list(doc: Document, tag: 'ul' | 'ol', items: string[]): HTMLElement {
  const el = doc.createElement(tag);
  for (const item of items) {
    const li = doc.createElement('li');
    appendInline(doc, li, item);
    el.appendChild(li);
  }
  return el;
}

/**
 * Appends a line's inline tokens. Text inside `**bold**` goes through the same pass, so a link
 * or code in bold still renders; it can hold no `*`, so bold never nests.
 */
function appendInline(doc: Document, parent: HTMLElement, text: string): void {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const token = m[0];
    const at = m.index ?? 0;
    if (at > last) parent.appendChild(doc.createTextNode(text.slice(last, at)));
    last = at + token.length;
    if (token.startsWith('**')) {
      const strong = doc.createElement('strong');
      appendInline(doc, strong, token.slice(2, -2));
      parent.appendChild(strong);
    } else if (token.startsWith('`')) {
      const code = doc.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith('[')) {
      const close = token.indexOf('](');
      parent.appendChild(link(doc, token.slice(close + 2, -1), token.slice(1, close)));
    } else {
      const trail = token.match(TRAILING)?.[0] ?? '';
      const url = trail ? token.slice(0, -trail.length) : token;
      parent.appendChild(link(doc, url, url));
      if (trail) parent.appendChild(doc.createTextNode(trail));
    }
  }
  if (last < text.length) parent.appendChild(doc.createTextNode(text.slice(last)));
}

function link(doc: Document, href: string, label: string): HTMLAnchorElement {
  const a = doc.createElement('a');
  a.href = href;
  a.textContent = label;
  if (href.startsWith('mailto:') || href.startsWith('tel:')) return a;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
