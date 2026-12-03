import { describe, expect, it } from 'vitest';
import { parseDomainLines, snippetFor } from './embed-format';

describe('parseDomainLines', () => {
  it('keeps one host per non-empty line, stripping a pasted scheme and path', () => {
    expect(parseDomainLines('https://Shop.example.com/a\n\n *.x.org \nhttp://localhost:8088/test.html')).toEqual([
      'shop.example.com',
      '*.x.org',
      'localhost',
    ]);
  });
  it('accepts commas as separators and drops duplicates', () => {
    expect(parseDomainLines('a.com, b.com\na.com')).toEqual(['a.com', 'b.com']);
  });
});

describe('snippetFor', () => {
  it('builds the script tag for the given origin', () => {
    expect(snippetFor('emb_x', 'https://acruxcore.com')).toBe('<script src="https://acruxcore.com/widget.js" data-agent="emb_x" async></script>');
  });
});
