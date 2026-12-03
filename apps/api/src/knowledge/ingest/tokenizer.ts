import { getEncoding, type Tiktoken } from 'js-tiktoken';

/**
 * Longest run of letters, of punctuation or of whitespace encoded whole, as plain BPE would.
 *
 * `js-tiktoken`'s merge loop is quadratic in the length of one pre-tokenizer piece, and a piece
 * is a run of letters, of punctuation or of whitespace. One 20,000-character run of a letter
 * took 23 s and blocked the event loop: in the API on a chunk edit, in the shared worker on
 * ingest. The cap has to be small, because text made of runs just under it is never sliced:
 * with a 256-character cap, 255-letter words cost 15 s per MB (45 s for `é` or emoji), so one
 * 10 MB file held the worker past its 30 s job lock. Measured on 1 MB of UTF-8, 16-character
 * runs cost 1.3 s for `a`, 1.8 s for `é` and 3.1 to 3.8 s for CJK or emoji, against 0.16 s for
 * prose. Almost every word, and every URL or identifier (they alternate letters and punctuation),
 * fits inside it, so ordinary text encodes exactly as before.
 */
const MAX_RUN_CHARS = 16;

/** Slice length for a run over {@link MAX_RUN_CHARS}. */
const SLICE_CHARS = 16;

/**
 * A run of letters, of punctuation and symbols, or of whitespace longer than
 * {@link MAX_RUN_CHARS} code points: the three piece classes of `cl100k_base` that can grow
 * without bound (digits come in pieces of at most three).
 */
const LONG_RUN = new RegExp(
  `\\p{L}{${MAX_RUN_CHARS + 1},}|[^\\s\\p{L}\\p{N}]{${MAX_RUN_CHARS + 1},}|\\s{${MAX_RUN_CHARS + 1},}`,
  'gu',
);

/** The two encoder calls the chunkers use. */
export interface BoundedTokenizer {
  /**
   * Encodes text as `cl100k_base` tokens. Identical to plain encoding for text with no run of
   * letters, punctuation or whitespace over 16 characters; a longer run is encoded in
   * 16-character slices, which gives a slightly different token count for that run but never
   * splits a character.
   */
  encode(text: string): number[];
  /** Decodes tokens; `decode(encode(text)) === text` for any text. */
  decode(tokens: number[]): string;
}

let encoder: Tiktoken | null = null;
let bounded: BoundedTokenizer | null = null;

/** Appends `items` to `out` without spreading them as call arguments, which a long array overflows. */
function append(out: number[], items: number[]): void {
  for (const t of items) out.push(t);
}

/**
 * Where to cut a long run near `at` so that no surrogate pair is split: a lone half would
 * encode as U+FFFD and decode as something else.
 */
function safeCut(run: string, at: number): number {
  if (at >= run.length) return run.length;
  const code = run.charCodeAt(at);
  return code >= 0xdc00 && code <= 0xdfff ? at - 1 : at;
}

/** Encodes `text`, slicing any run over {@link MAX_RUN_CHARS} so the encoder stays linear. */
function encodeBounded(enc: Tiktoken, text: string): number[] {
  const out: number[] = [];
  let last = 0;
  for (const match of text.matchAll(LONG_RUN)) {
    const start = match.index;
    if (start > last) append(out, enc.encode(text.slice(last, start)));
    const run = match[0];
    for (let i = 0; i < run.length; ) {
      const end = safeCut(run, i + SLICE_CHARS);
      append(out, enc.encode(run.slice(i, end)));
      i = end;
    }
    last = start + run.length;
  }
  if (last < text.length) append(out, enc.encode(text.slice(last)));
  return out;
}

/** @returns The shared `cl100k_base` tokenizer, created on first use, with bounded encoding. */
export function tokenizer(): BoundedTokenizer {
  if (!bounded) {
    const enc = (encoder ??= getEncoding('cl100k_base'));
    bounded = { encode: (text) => encodeBounded(enc, text), decode: (tokens) => enc.decode(tokens) };
  }
  return bounded;
}
