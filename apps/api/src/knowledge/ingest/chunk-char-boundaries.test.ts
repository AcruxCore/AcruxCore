import { splitText } from './text-splitter';
import { chunkFixed } from './chunkers/fixed';
import { chunkMarkdown } from './chunkers/markdown';
import { chunkSemantic } from './chunkers/semantic';

// cl100k tokens can hold part of a multi-byte character. A chunker that cut on any token
// boundary and decoded each piece apart stored U+FFFD at chunk edges: 2 of 6 seven-token windows
// of this text did. CJK text has no ". " sentence breaks, so the default strategy reaches its
// hard token windows on any long CJK paragraph.
const CJK = '日本語のテキストには絵文字😀🎉も含まれます、そして長い段落が続きます'.repeat(20);
const REPLACEMENT = '�';

describe('chunk edges never split a character', () => {
  it.each([3, 5, 7, 11, 16])('chunkFixed with %i-token windows', (chunkSize) => {
    const noOverlap = chunkFixed(CJK, { chunkSize, chunkOverlap: 0 });
    expect(noOverlap.map((c) => c.content).join('')).toBe(CJK);
    for (const c of chunkFixed(CJK, { chunkSize, chunkOverlap: Math.floor(chunkSize / 2) })) {
      expect(c.content).not.toContain(REPLACEMENT);
      expect(c.tokenCount).toBeLessThanOrEqual(chunkSize);
    }
  });

  it.each([5, 7, 11, 16])('splitText and chunkMarkdown with %i-token chunks', (chunkSize) => {
    expect(splitText(CJK, { chunkSize, chunkOverlap: 0 }).map((c) => c.content).join('')).toBe(CJK);
    const overlapping = [
      ...splitText(CJK, { chunkSize, chunkOverlap: 3 }),
      ...splitText(`${CJK}\n\n${CJK}`, { chunkSize, chunkOverlap: 4 }),
      ...chunkMarkdown(`# 見出し\n${CJK}`, { chunkSize: chunkSize + 6, chunkOverlap: 3 }),
    ];
    for (const c of overlapping) {
      expect(c.content).not.toContain(REPLACEMENT);
      expect(c.tokenCount).toBeLessThanOrEqual(chunkSize + 6);
    }
  });

  it.each([5, 7, 11, 16])('chunkSemantic with %i-token chunks', async (chunkSize) => {
    const out = await chunkSemantic(CJK, { chunkSize }, async (texts) => texts.map((_, i) => [i % 2, 1]));
    expect(out.map((c) => c.content).join('')).toBe(CJK);
    for (const c of out) expect(c.content).not.toContain(REPLACEMENT);
  });
});
