import { splitParagraphs, splitSentences } from './split-points';
import { parseHeadingLine } from './chunkers/heading-line';

/** A seeded generator, so a failure names an input that can be re-run. */
function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s / 2 ** 31;
  };
}

function randomText(rand: () => number, alphabet: string[], maxLen: number): string {
  const len = Math.floor(rand() * maxLen);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[Math.floor(rand() * alphabet.length)];
  return out;
}

// The old patterns, kept here as the reference the linear versions must match exactly.
const OLD_PARAGRAPHS = /(?<=\n\s*\n)/;
const OLD_SENTENCES = /(?<=[.!?]\s+)/;
const OLD_HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;

describe('split points and heading lines match the regexes they replace', () => {
  it('splitParagraphs equals split(/(?<=\\n\\s*\\n)/) on 20,000 random texts', () => {
    const rand = seeded(7);
    const alphabet = ['\n', '\n', ' ', '\t', '\r', '\u00a0', 'a', '.', '\u2028'];
    for (let i = 0; i < 20_000; i++) {
      const text = randomText(rand, alphabet, 14);
      expect([text, splitParagraphs(text)]).toEqual([text, text.split(OLD_PARAGRAPHS)]);
    }
  });

  it('splitSentences equals split(/(?<=[.!?]\\s+)/) on 20,000 random texts', () => {
    const rand = seeded(11);
    const alphabet = ['.', '!', '?', ' ', ' ', '\n', '\t', '\u00a0', 'a', 'b'];
    for (let i = 0; i < 20_000; i++) {
      const text = randomText(rand, alphabet, 14);
      expect([text, splitSentences(text)]).toEqual([text, text.split(OLD_SENTENCES)]);
    }
  });

  it('parseHeadingLine equals the old heading pattern on 20,000 random lines', () => {
    const rand = seeded(13);
    const alphabet = ['#', '#', '#', ' ', ' ', '\t', 'a', 'b', '\r', '\u00a0', '\u2028'];
    for (let i = 0; i < 20_000; i++) {
      const line = randomText(rand, alphabet, 14);
      const old = OLD_HEADING.exec(line);
      const expected = old ? { level: old[1]!.length, title: old[2]!.trim() } : null;
      expect([line, parseHeadingLine(line)]).toEqual([line, expected]);
    }
  });

  it('reads ordinary headings', () => {
    expect(parseHeadingLine('## Returns')).toEqual({ level: 2, title: 'Returns' });
    expect(parseHeadingLine('   ### Returns and refunds ###  ')).toEqual({ level: 3, title: 'Returns and refunds' });
    expect(parseHeadingLine('#Returns')).toBeNull();
    expect(parseHeadingLine('    # code')).toBeNull();
  });
});
