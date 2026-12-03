import { splitParagraphs, splitSentences } from '../split-points';
import { tokenizer } from '../tokenizer';
import { tokenWindows } from '../token-boundary';
import type { TextChunk } from '../text-splitter';

/** A sentence (or, for one longer than `chunkSize`, a token window of it) with its token count. */
interface Unit {
  text: string;
  tokens: number;
}

/** A paragraph that is only a Markdown heading line (`## Returns`), up to three spaces indented. */
const HEADING_ONLY = /^ {0,3}#{1,6}[ \t]+\S[^\n]*$/;

/**
 * Same pieces as `splitText`: paragraphs, then sentences, then hard windows for an over-long
 * sentence. A paragraph that is only a heading is not a piece of its own: it is joined to the
 * first sentence after it (to the last piece when nothing follows), so no boundary can fall
 * right after a heading and leave it as a chunk with no text.
 */
function units(text: string, chunkSize: number): Unit[] {
  const enc = tokenizer();
  const out: Unit[] = [];
  let heading = '';
  const push = (piece: string): void => {
    const tokens = enc.encode(piece);
    if (tokens.length <= chunkSize) {
      out.push({ text: piece, tokens: tokens.length });
      return;
    }
    for (const window of tokenWindows(tokens, chunkSize)) out.push({ text: enc.decode(window), tokens: window.length });
  };
  for (const para of splitParagraphs(text)) {
    if (HEADING_ONLY.test(para.trim())) {
      heading += para;
      continue;
    }
    for (const sentence of splitSentences(para)) {
      if (sentence.trim() === '') continue;
      push(heading + sentence);
      heading = '';
    }
  }
  if (heading.trim() !== '') {
    const last = out.pop();
    push((last?.text ?? '') + heading);
  }
  return out;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/** The `p` quantile (0–1) of `values`, interpolating between neighbours. */
function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const pos = p * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/**
 * Splits a document where its meaning changes. Every sentence is embedded, the cosine
 * similarity of each neighbouring pair is computed, and a new chunk starts wherever that
 * similarity is below the 25th percentile of the document's own pairs. A chunk is also cut
 * early rather than pass `chunkSize`. A Markdown heading paragraph travels with the sentence
 * after it, so it is never a chunk on its own. There is no overlap. A document of two sentences or
 * fewer is one chunk and costs no embedding call.
 *
 * @param text - The document's plain text.
 * @param opts - `chunkSize` > 0, in tokens.
 * @param embed - Embeds many strings at once, one vector each, in order. Called once with every sentence.
 * @returns Chunks in document order; empty for blank text.
 * @throws Whatever `embed` throws, unchanged.
 */
export async function chunkSemantic(
  text: string,
  opts: { chunkSize: number },
  embed: (texts: string[]) => Promise<number[][]>,
): Promise<TextChunk[]> {
  const parts = units(text, opts.chunkSize);
  const boundary = new Set<number>();
  if (parts.length > 2) {
    const vectors = await embed(parts.map((u) => u.text.trim()));
    const sims = parts.slice(1).map((_, i) => cosine(vectors[i]!, vectors[i + 1]!));
    const cutoff = percentile(sims, 0.25);
    sims.forEach((s, i) => {
      if (s < cutoff) boundary.add(i + 1);
    });
  }

  const out: TextChunk[] = [];
  let current = '';
  const flush = (): void => {
    const content = current.trim();
    if (content !== '') out.push({ content, tokenCount: tokenizer().encode(content).length });
    current = '';
  };
  // The size check encodes the joined text: encoding the pieces apart can undercount, because
  // tokens may merge or split across a sentence boundary.
  parts.forEach((u, i) => {
    if (current !== '' && (boundary.has(i) || tokenizer().encode((current + u.text).trim()).length > opts.chunkSize)) flush();
    current += u.text;
  });
  flush();
  return out;
}
