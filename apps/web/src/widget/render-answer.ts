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
 * Turns an agent's answer into DOM nodes for the widget.
 *
 * The answer comes from a model that may have read untrusted documents, so it is never
 * parsed as HTML: every piece of text goes in as a text node, and the only elements made
 * are `p`, `br`, `ul`/`ol`/`li`, `pre`, `strong`, `code` and `a`. A link's `href` is http(s), opened
 * in a new tab with `rel="noopener noreferrer"`, a `mailto:` address or a `tel:` number.
 *
 * A fenced code block (three backticks) becomes one `pre` block that keeps its blank lines and
 * indentation; a fence still open at the end of the text runs to the end, so a streaming
 * answer shows its code as code. Outside fences, blocks are separated by blank lines. A block
 * whose lines all start with `- ` or `* ` is a
 * bulleted list; one whose lines all start with `1. ` style numbers is a numbered list;
 * anything else is a paragraph whose single line breaks are kept.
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
    if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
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
