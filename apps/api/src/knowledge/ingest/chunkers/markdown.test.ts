import { chunkMarkdown } from './markdown';

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const opts = { chunkSize: 100, chunkOverlap: 10 };

describe('chunkMarkdown', () => {
  it('makes one chunk per heading section, led by the heading path', () => {
    const md = ['Intro text.', '# Billing', 'Pay monthly.', '## Refunds', 'Within 30 days.', '## Invoices', 'Sent by email.', '# Support', 'Call us.'].join('\n');
    const out = chunkMarkdown(md, opts).map((c) => c.content);
    expect(out).toEqual([
      'Intro text.',
      'Billing\nPay monthly.',
      'Billing > Refunds\nWithin 30 days.',
      'Billing > Invoices\nSent by email.',
      'Support\nCall us.',
    ]);
  });

  it('does not treat a # line inside a fenced code block as a heading', () => {
    const md = ['# Setup', 'Run this:', '```bash', '# not a heading', 'npm install', '```', 'Done.'].join('\n');
    const out = chunkMarkdown(md, opts);
    expect(out).toHaveLength(1);
    expect(out[0]!.content).toContain('# not a heading');
    expect(out[0]!.content.startsWith('Setup\n')).toBe(true);
  });

  it('splits a section over chunkSize and keeps the heading path on every piece', () => {
    const md = `# Long\n\n${Array.from({ length: 12 }, (_, p) => `${words(30)}.`).join('\n\n')}`;
    const out = chunkMarkdown(md, opts);
    expect(out.length).toBeGreaterThan(3);
    for (const c of out) {
      expect(c.content.split('\n')[0]).toBe('Long');
      expect(c.tokenCount).toBeLessThanOrEqual(opts.chunkSize);
    }
  });

  it('is empty for blank text', () => {
    expect(chunkMarkdown('\n\n', opts)).toEqual([]);
  });
});
