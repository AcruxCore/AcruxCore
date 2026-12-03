import { splitParagraphs, splitSentences } from './split-points';
import { tokenizer } from './tokenizer';
import { alignCut, tokenWindows } from './token-boundary';

/** Chunking settings, in tokens. */
export interface SplitOptions {
  /** Most tokens per chunk. */
  chunkSize: number;
  /** Tokens each chunk repeats from the end of the one before it. */
  chunkOverlap: number;
}

/** One chunk of a document. */
export interface TextChunk {
  content: string;
  tokenCount: number;
}

const enc = tokenizer;

/**
 * Counts tokens the way the splitter does, so an edited chunk's `tokenCount` is comparable
 * with the ones ingestion wrote.
 *
 * @param text - Any text.
 * @returns Its length in `cl100k_base` tokens; 0 for the empty string.
 */
export function countTokens(text: string): number {
  return enc().encode(text).length;
}

/**
 * Splits text into the smallest pieces that need no cutting: paragraphs, then the
 * sentences of a paragraph too long for one chunk, then fixed token windows of a
 * sentence still too long. Each piece keeps the whitespace that followed it, so packing
 * them back together reproduces the text.
 */
function atoms(text: string, chunkSize: number): number[][] {
  const out: number[][] = [];
  const paragraphs = splitParagraphs(text);
  for (const para of paragraphs) {
    const tokens = enc().encode(para);
    if (tokens.length <= chunkSize) {
      if (tokens.length > 0) out.push(tokens);
      continue;
    }
    for (const sentence of splitSentences(para)) {
      const st = enc().encode(sentence);
      if (st.length <= chunkSize) {
        if (st.length > 0) out.push(st);
        continue;
      }
      for (const window of tokenWindows(st, chunkSize)) out.push(window);
    }
  }
  return out;
}

/**
 * Splits a document for embedding: paragraph, then sentence, then hard token boundaries,
 * greedily packed up to `chunkSize` tokens (`cl100k_base`). Each chunk after the first
 * starts with the last `chunkOverlap` tokens of the chunk before it, shortened when the
 * next piece would otherwise push the chunk past `chunkSize`. No cut splits a multi-byte
 * character: a hard window ends, and an overlap starts, at the nearest token boundary that keeps
 * every character whole.
 *
 * @param text - The document's plain text.
 * @param opts - `chunkSize` > 0, `0 ≤ chunkOverlap < chunkSize`.
 * @returns Chunks in document order; empty for empty or whitespace-only text.
 */
export function splitText(text: string, opts: SplitOptions): TextChunk[] {
  if (text.trim() === '') return [];
  const { chunkSize, chunkOverlap } = opts;
  const chunks: number[][] = [];
  let current: number[] = [];
  let currentHasNew = false;

  for (const atom of atoms(text, chunkSize)) {
    if (current.length + atom.length > chunkSize && currentHasNew) {
      chunks.push(current);
      const keep = Math.max(0, Math.min(chunkOverlap, chunkSize - atom.length));
      current = keep > 0 ? current.slice(alignCut(current, current.length - keep, current.length)) : [];
      currentHasNew = false;
    }
    current = current.concat(atom);
    currentHasNew = true;
  }
  if (currentHasNew) chunks.push(current);

  return chunks
    .map((tokens) => ({ content: enc().decode(tokens).trim(), tokenCount: tokens.length }))
    .filter((c) => c.content !== '');
}
