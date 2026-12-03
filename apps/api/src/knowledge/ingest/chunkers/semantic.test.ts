import { chunkSemantic } from './semantic';
import { countTokens } from '../text-splitter';

/** Cat sentences point one way, rocket sentences the other. */
const embed = async (texts: string[]) => texts.map((t) => (/cat/i.test(t) ? [1, 0] : [0, 1]));

const cats = ['Cats purr softly.', 'A cat sleeps all day.', 'Every cat likes milk.'];
const rockets = ['Rockets burn fuel.', 'Rocket stages separate.', 'Rockets reach orbit.'];

describe('chunkSemantic', () => {
  it('starts a new chunk where the topic changes', async () => {
    const out = await chunkSemantic([...cats, ...rockets].join(' '), { chunkSize: 500 }, embed);
    expect(out.map((c) => c.content)).toEqual([cats.join(' '), rockets.join(' ')]);
  });

  it('never lets a chunk pass chunkSize, cutting early', async () => {
    const out = await chunkSemantic([...cats, ...rockets].join(' '), { chunkSize: 10 }, embed);
    expect(out.length).toBeGreaterThan(2);
    for (const c of out) expect(c.tokenCount).toBeLessThanOrEqual(10);
    expect(out.map((c) => c.content).join(' ')).toBe([...cats, ...rockets].join(' '));
    expect(out[0]!.tokenCount).toBe(countTokens(out[0]!.content));
  });

  it('keeps a document of two sentences or fewer as one chunk, without calling the embedder', async () => {
    const spy = jest.fn(embed);
    const out = await chunkSemantic('Cats purr. Rockets roar.', { chunkSize: 500 }, spy);
    expect(out).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
    expect(await chunkSemantic('  ', { chunkSize: 500 }, spy)).toEqual([]);
  });

  it('measures a chunk by encoding the joined text, so tokenCount never passes chunkSize', async () => {
    const mixed = Array.from({ length: 60 }, (_, i) => ['Hi.\n', 'Ok! ', '日本語。 ', 'é. ', '😀. ', `n${i}. `][i % 6]).join('');
    for (const chunkSize of [5, 9, 16]) {
      const out = await chunkSemantic(mixed, { chunkSize }, async (t) => t.map((_, i) => [i % 2, 1]));
      for (const c of out) expect(c.tokenCount).toBeLessThanOrEqual(chunkSize);
    }
  });
  it('keeps a markdown heading with the paragraph under it, never as a chunk of its own', async () => {
    const doc = [
      '# Help centre',
      '## Returns',
      'Return any item within 30 days. Refunds go back to the original card. Return labels are free. Returns need the receipt. Refunds take five days. Return shipping is on us.',
      '## Shipping',
      'Orders ship within two days. Tracking arrives by email. Shipping is free over $50. Orders leave from Lahore. Tracking updates hourly. Shipping abroad takes a week.',
      '### Careers',
      'We hire engineers every quarter. Apply on the careers page. Interviews are remote. We hire designers too. Apply with a portfolio. Interviews take two rounds.',
    ].join('\n\n');
    // A bare heading's vector is far from the sentences on both sides, as with real embeddings,
    // so before headings were joined to their text a boundary fell on each side of one.
    const vec = (t: string): number[] => {
      const s = t.trim();
      if (/^#/.test(s) && !/\n/.test(s)) return [0.15, 0.15, 0.15, 1];
      if (/return|refund/i.test(s)) return [1, 0, 0, 0];
      if (/ship|track|order/i.test(s)) return [0, 1, 0, 0];
      return [0, 0, 1, 0];
    };
    const out = await chunkSemantic(doc, { chunkSize: 500 }, async (texts) => texts.map(vec));
    expect(out.length).toBeGreaterThan(1);
    for (const c of out) expect(c.content).not.toMatch(/^(\s*#{1,6}\s[^\n]*\s*)+$/);
    expect(out.find((c) => c.content.includes('## Returns'))?.content).toContain('Return any item within 30 days.');
    expect(out.find((c) => c.content.includes('## Shipping'))?.content).toContain('Orders ship within two days.');
    expect(out.find((c) => c.content.includes('### Careers'))?.content).toContain('We hire engineers every quarter.');
  });

  it('keeps a trailing heading with the text before it rather than alone', async () => {
    const doc = [...cats, ...rockets, '## See also'].join('\n\n');
    const vec = (t: string) => (/^#/.test(t.trim()) ? [0, 0.1, 1] : /cat/i.test(t) ? [1, 0, 0] : [0, 1, 0]);
    const out = await chunkSemantic(doc, { chunkSize: 500 }, async (texts) => texts.map(vec));
    for (const c of out) expect(c.content).not.toMatch(/^\s*#{1,6}\s[^\n]*$/);
    expect(out[out.length - 1]!.content).toMatch(/Rockets reach orbit\.\s+## See also$/);
  });
});
