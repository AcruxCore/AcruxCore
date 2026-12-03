import { getEncoding } from 'js-tiktoken';
import { chunkFixed } from './fixed';

const enc = getEncoding('cl100k_base');

describe('chunkFixed', () => {
  // 10 words, one token each. (Ids 1000-1009 decode to one 18-letter run, which the bounded
  // tokenizer slices, so their windows no longer match plain encoding.)
  const text = ' one two three four five six seven eight nine ten';
  const tokens = enc.encode(text);

  it('cuts exact windows and starts each one chunkSize - chunkOverlap tokens later', () => {
    const out = chunkFixed(text, { chunkSize: 4, chunkOverlap: 1 });
    expect(out.map((c) => enc.encode(c.content).length)).toEqual(out.map((c) => c.tokenCount));
    expect(out.map((c) => c.tokenCount)).toEqual([4, 4, 4]);
    expect(out.map((c) => c.content)).toEqual([
      enc.decode(tokens.slice(0, 4)).trim(),
      enc.decode(tokens.slice(3, 7)).trim(),
      enc.decode(tokens.slice(6, 10)).trim(),
    ]);
  });

  it('with no overlap the windows tile the text', () => {
    const out = chunkFixed(text, { chunkSize: 5, chunkOverlap: 0 });
    expect(out.map((c) => c.tokenCount)).toEqual([5, 5]);
  });

  it('is empty for blank text and one chunk for a short one', () => {
    expect(chunkFixed('  \n ', { chunkSize: 4, chunkOverlap: 1 })).toEqual([]);
    expect(chunkFixed('hello there', { chunkSize: 100, chunkOverlap: 10 })).toHaveLength(1);
  });
});
