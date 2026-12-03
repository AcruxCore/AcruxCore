import { splitText } from './text-splitter';
import { chunkMarkdown } from './chunkers/markdown';
import { chunkSemantic } from './chunkers/semantic';

const opts = { chunkSize: 500, chunkOverlap: 50 };
const embed = async (texts: string[]) => texts.map(() => [1, 0]);

/** Milliseconds `fn` takes: the faster of two runs, so one pause on a busy machine does not count. */
async function fastest(fn: () => unknown): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < 2; i++) {
    const start = process.hrtime.bigint();
    await fn();
    times.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  return Math.min(...times);
}

/**
 * Describes how `fn`'s time grows from an input of size `n` to one 4 times larger. Linear code
 * takes about 4 times as long, quadratic code 16 times and cubic code 64 times. A ratio holds
 * on a loaded CI runner, where a fixed time limit failed the fixed code. A large run under
 * 100 ms passes whatever its ratio: at that size timer noise decides the ratio, and every
 * input here took 400 ms or more on the slow code.
 *
 * @returns 'linear', or the two timings when the input grew too slowly to pass.
 */
async function growth(make: (n: number) => string, fn: (text: string) => unknown, n: number): Promise<string> {
  const small = make(n);
  const large = make(4 * n);
  const smallMs = await fastest(() => fn(small));
  const largeMs = await fastest(() => fn(large));
  const ratio = largeMs / Math.max(smallMs, 5);
  return largeMs < 100 || ratio < 8 ? 'linear' : `${ratio.toFixed(1)}x (${Math.round(smallMs)} ms, then ${Math.round(largeMs)} ms)`;
}

// Text from an upload, a paste or a crawled page is chunked in the shared worker. Each input
// here made a backtracking regex super-linear: the heading regex cubic (3 s at 2,000 spaces),
// the paragraph and sentence lookbehinds quadratic. A 1 MB paste stalled the worker for hours.
describe('chunking crafted text stays linear', () => {
  it.each([
    ['a heading marker, spaces and a lone CR', (n: number) => `#${' '.repeat(n)}\r`, 500],
    ['a heading whose title is a long space run', (n: number) => `# a${' '.repeat(n)}b`, 5000],
    ['a heading with a long tab run before closing hashes', (n: number) => `## a${'\t'.repeat(n)}x ##`, 5000],
  ])('chunkMarkdown: %s', async (_name, make, n) => {
    expect(await growth(make, (text) => chunkMarkdown(text, opts), n)).toBe('linear');
  });

  it.each([
    ['many blank lines that hold a space', (n: number) => `x${'\n \n '.repeat(n)}`, 12_500],
    ['a sentence end followed by a long space run', (n: number) => `a.${' '.repeat(n)}b`, 12_500],
  ])('splitText and chunkSemantic: %s', async (_name, make, n) => {
    expect(await growth(make, (text) => splitText(text, opts), n)).toBe('linear');
    expect(await growth(make, (text) => chunkSemantic(text, { chunkSize: 500 }, embed), n)).toBe('linear');
  });
});
