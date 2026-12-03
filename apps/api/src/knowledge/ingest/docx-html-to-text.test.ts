import { docxHtmlToText } from './docx-html-to-text';

describe('docxHtmlToText', () => {
  it('keeps headings, paragraphs, lists, tables, breaks and decodes entities', () => {
    const html =
      '<h1>Title</h1><h2>Part <em>two</em></h2><p>Fish &amp; chips &lt;3 &#233;&#xE8; <strong>bold</strong> <a href="x">link</a><sup>1</sup></p>' +
      '<p>Line one<br />Line two<img src="data:x" /></p>' +
      '<ul><li>apple</li><li>pear<ul><li>green</li></ul></li></ul>' +
      '<ol><li>first</li><li>second</li></ol><ol><li>again</li></ol>' +
      '<table><tr><td><p>a</p></td><td>b &amp; c</td></tr><tr><td>d</td><td>e</td></tr></table><p></p><p>End</p>';
    expect(docxHtmlToText(html)).toBe(
      [
        '# Title',
        '## Part two',
        'Fish & chips <3 éè bold link1',
        'Line one\nLine two',
        '- apple\n- pear\n  - green',
        '1. first\n2. second',
        '1. again',
        'a | b & c\nd | e',
        'End',
      ].join('\n\n'),
    );
  });

  it('returns an empty string for a document with no text', () => {
    expect(docxHtmlToText('<p></p>')).toBe('');
  });

  it('skips table rows whose cells are all empty', () => {
    expect(docxHtmlToText('<table><tr><td></td><td><p></p></td></tr><tr><td>a</td><td>b</td></tr></table>')).toBe('a | b');
  });

  it('keeps text that follows a nested list inside the same item', () => {
    expect(docxHtmlToText('<ul><li>outer<ul><li>inner</li></ul>after</li><li>next</li></ul>')).toBe('- outer\n  - inner\n  after\n- next');
  });
});
