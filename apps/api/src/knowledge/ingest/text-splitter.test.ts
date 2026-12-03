import { getEncoding } from 'js-tiktoken';
import { splitText } from './text-splitter';

const enc = getEncoding('cl100k_base');
const words = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `w${i + from}`).join(' ');

describe('splitText', () => {
  it('returns nothing for empty or whitespace-only text', () => {
    expect(splitText('', { chunkSize: 100, chunkOverlap: 10 })).toEqual([]);
    expect(splitText('  \n\n  ', { chunkSize: 100, chunkOverlap: 10 })).toEqual([]);
  });

  it('keeps a short text as one chunk', () => {
    const out = splitText('Refunds are accepted within 30 days.', { chunkSize: 100, chunkOverlap: 10 });
    expect(out).toHaveLength(1);
    expect(out[0]!.content).toBe('Refunds are accepted within 30 days.');
    expect(out[0]!.tokenCount).toBe(enc.encode('Refunds are accepted within 30 days.').length);
  });

  it('never makes a chunk longer than chunkSize tokens', () => {
    const text = Array.from({ length: 40 }, (_, p) => `${words(30, p * 30)}.`).join('\n\n');
    const out = splitText(text, { chunkSize: 120, chunkOverlap: 20 });
    expect(out.length).toBeGreaterThan(5);
    for (const c of out) expect(c.tokenCount).toBeLessThanOrEqual(120);
  });

  it('starts each chunk with the end of the one before it', () => {
    const text = Array.from({ length: 20 }, (_, p) => `${words(20, p * 20)}.`).join(' ');
    const out = splitText(text, { chunkSize: 80, chunkOverlap: 15 });
    expect(out.length).toBeGreaterThan(2);
    const firstWord = out[1]!.content.split(/\s+/)[0]!;
    expect(out[0]!.content.slice(-200)).toContain(firstWord);

    const none = splitText(text, { chunkSize: 80, chunkOverlap: 0 });
    const firstWordNoOverlap = none[1]!.content.split(/\s+/)[0]!.replace(/\W/g, '');
    expect(none[0]!.content.split(/\s+/).map((w) => w.replace(/\W/g, ''))).not.toContain(firstWordNoOverlap);
  });

  it('hard-splits one sentence longer than chunkSize', () => {
    const out = splitText(words(3000), { chunkSize: 500, chunkOverlap: 50 });
    expect(out.length).toBeGreaterThanOrEqual(7);
    for (const c of out) expect(c.tokenCount).toBeLessThanOrEqual(500);
    // Nothing is lost: the last word survives.
    expect(out[out.length - 1]!.content).toContain('w2999');
  });
});
