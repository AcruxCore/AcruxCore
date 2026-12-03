import { tokenizer } from '../tokenizer';
import { alignCut } from '../token-boundary';
import type { SplitOptions, TextChunk } from '../text-splitter';

/**
 * Cuts text into plain `cl100k_base` token windows, ignoring paragraphs and sentences.
 * Window `n` starts `chunkSize - chunkOverlap` tokens after window `n - 1`, so neighbours
 * share `chunkOverlap` tokens (a window can start or end inside a word). A cut that would split
 * a multi-byte character moves to the nearest token boundary that does not, ending a window up
 * to three tokens early or sharing up to three tokens fewer, so no chunk holds U+FFFD.
 *
 * @param text - The document's plain text.
 * @param opts - `chunkSize` > 0, `0 ≤ chunkOverlap < chunkSize`.
 * @returns Chunks in document order; empty for empty or whitespace-only text.
 */
export function chunkFixed(text: string, opts: SplitOptions): TextChunk[] {
  if (text.trim() === '') return [];
  const tokens = tokenizer().encode(text);
  const out: TextChunk[] = [];
  for (let start = 0; start < tokens.length; ) {
    const end = alignCut(tokens, Math.min(start + opts.chunkSize, tokens.length), start + 1);
    const window = tokens.slice(start, end);
    const content = tokenizer().decode(window).trim();
    if (content !== '') out.push({ content, tokenCount: window.length });
    if (end >= tokens.length) break;
    start = Math.max(start + 1, alignCut(tokens, Math.max(start + 1, end - opts.chunkOverlap), end));
  }
  return out;
}
