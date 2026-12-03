/**
 * Inline tokens: **bold**, `code`, [label](https://…), [label](mailto:name@host) and bare
 * http(s) URLs. A markdown link to any other scheme (`javascript:`, `data:`) does not match,
 * so it stays plain text. A mailto address may hold no colon, so no scheme can follow it.
 */
const INLINE =
  /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\((?:https?:\/\/[^\s)]+|mailto:[^\s():@]+@[^\s():@]+)\)|https?:\/\/[^\s<>"']+)/g;
/** Punctuation that ends a sentence rather than a bare URL. */
const TRAILING = /[.,;:!?)\]]+$/;

/**
 * Turns an agent's answer into DOM nodes for the widget.
 *
 * The answer comes from a model that may have read untrusted documents, so it is never
 * parsed as HTML: every piece of text goes in as a text node, and the only elements made
 * are `p`, `br`, `ul`/`ol`/`li`, `strong`, `code` and `a`. A link's `href` is http(s), opened
 * in a new tab with `rel="noopener noreferrer"`, or a `mailto:` address.
 *
 * Blocks are separated by blank lines. A block whose lines all start with `- ` or `* ` is a
 * bulleted list; one whose lines all start with `1. ` style numbers is a numbered list;
 * anything else is a paragraph whose single line breaks are kept.
 *
 * @param text - The answer text.
 * @param doc - The document to create nodes in.
 * @returns A fragment holding the rendered blocks.
 */
export function renderAnswer(text: string, doc: Document): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const blocks = text.replace(/\r\n/g, '\n').split(/\n\s*\n/);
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
  return frag;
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

function appendInline(doc: Document, parent: HTMLElement, text: string): void {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const token = m[0];
    const at = m.index ?? 0;
    if (at > last) parent.appendChild(doc.createTextNode(text.slice(last, at)));
    last = at + token.length;
    if (token.startsWith('**')) {
      const strong = doc.createElement('strong');
      strong.textContent = token.slice(2, -2);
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
  if (href.startsWith('mailto:')) return a;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
