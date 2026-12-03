import { getEncoding } from 'js-tiktoken';
import { tokenizer } from './tokenizer';
import { countTokens, splitText } from './text-splitter';
import { chunkFixed } from './chunkers/fixed';
import { chunkMarkdown } from './chunkers/markdown';
import { chunkSemantic } from './chunkers/semantic';

const plain = getEncoding('cl100k_base');

/** Milliseconds `fn` takes, run once. */
function elapsed(fn: () => unknown): number {
  const start = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - start) / 1e6;
}

// js-tiktoken's merge loop is quadratic in the length of one pre-tokenizer piece: one 20,000
// character run of a letter took 23 s, blocking the API (a chunk edit) or the worker (ingest).
// The fixed code takes well under a second. The limits leave room for a loaded CI runner,
// which ran these several times slower than a laptop.
const RUNS = ['a'.repeat(20_000), ' '.repeat(20_000), '!'.repeat(20_000), 'é'.repeat(20_000), '😀'.repeat(10_000)];

describe('tokenizer on long unbroken runs', () => {
  it.each(RUNS.map((r) => [JSON.stringify(r.slice(0, 2)), r]))('encodes a 20,000-character run of %s quickly', (_name, run) => {
    expect(elapsed(() => tokenizer().encode(run))).toBeLessThan(5000);
  });

  it('chunks a long run quickly with every strategy that counts tokens', async () => {
    const run = `intro\n\n${'a'.repeat(20_000)}\n\nend.`;
    const opts = { chunkSize: 500, chunkOverlap: 50 };
    expect(elapsed(() => countTokens(run))).toBeLessThan(5000);
    expect(elapsed(() => splitText(run, opts))).toBeLessThan(5000);
    expect(elapsed(() => chunkFixed(run, opts))).toBeLessThan(5000);
    expect(elapsed(() => chunkMarkdown(`# Title\n${run}`, opts))).toBeLessThan(5000);
    const start = Date.now();
    await chunkSemantic(run, { chunkSize: 500 }, async (texts) => texts.map(() => [1, 0]));
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it('grows linearly: a 200,000-character run takes about 10 times as long as a 20,000-character one', () => {
    const split = (n: number) => elapsed(() => splitText('é'.repeat(n), { chunkSize: 500, chunkOverlap: 50 }));
    const small = Math.min(split(20_000), split(20_000));
    // Linear is 10×; quadratic would be 100×.
    expect(split(200_000) / small).toBeLessThan(30);
  });

  // Runs just under the slicing threshold were never sliced: 256 KB of 255-letter words took
  // 4 s, so a 10 MB file blocked the shared ingest worker past its 30 s job lock. That code took
  // 6 to 7 times as long on 128-letter words as on 16-letter ones, and 12 to 14 times on
  // 255-letter words; the fixed code takes at most 2 times. A time limit cannot tell the two
  // apart on a slow CI runner, so each length is compared with 16-letter words of the same
  // character, timed on the same machine. The limit of 6 leaves room for a noisy runner, which
  // once measured 4.4 on the fixed code.
  it.each(['a', 'é', '中', '😀', '!'])('encodes %s words of every length about as fast as short words', (ch) => {
    const text = (length: number) => {
      const word = `${ch.repeat(length)} `;
      return word.repeat(Math.ceil((32 * 1024) / Buffer.byteLength(word)));
    };
    const fastest = (t: string) => Math.min(...[1, 2, 3].map(() => elapsed(() => tokenizer().encode(t))));
    const base = fastest(text(16));
    for (const length of [17, 32, 64, 128, 255]) {
      const ratio = fastest(text(length)) / base;
      expect(`${length}-character words: ${ratio < 6 ? 'fast' : `${ratio.toFixed(1)}x slower`}`).toBe(`${length}-character words: fast`);
    }
  });

  it('decodes back to exactly the text it encoded, across the cut points', () => {
    for (const text of [...RUNS, `x${'ab'.repeat(300)}y 😀${'é'.repeat(257)}`, 'Refunds are accepted within 30 days.']) {
      expect(tokenizer().decode(tokenizer().encode(text))).toBe(text);
    }
  });

  it('gives the same tokens as plain encoding for ordinary text', () => {
    const prose = Array.from({ length: 200 }, (_, i) => `Sentence ${i} has some words, numbers like ${i * 37} and punctuation!`).join('\n\n');
    const code = 'function add(a: number, b: number): number {\n  return a + b; // sum\n}\n'.repeat(50);
    const url = 'Read https://docs.example.com/guides/knowledge-bases/upload-documents?tab=python#limits first.';
    for (const text of [prose, code, url, '{"a": [1, 2, 3], "b": "x"}']) {
      expect(tokenizer().encode(text)).toEqual(plain.encode(text));
    }
  });
});
