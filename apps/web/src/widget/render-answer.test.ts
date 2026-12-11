// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderAnswer } from './render-answer';

function html(text: string): HTMLDivElement {
  const div = document.createElement('div');
  div.appendChild(renderAnswer(text, document));
  return div;
}

describe('renderAnswer', () => {
  it('shows HTML in an answer as text and never creates its elements', () => {
    const div = html('<img src=x onerror=alert(1)> <script>alert(2)</script>');
    expect(div.querySelector('img, script')).toBeNull();
    expect(div.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('makes no link for a javascript: target', () => {
    const div = html('[click](javascript:alert(1))');
    expect(div.querySelector('a')).toBeNull();
    expect(div.textContent).toContain('[click](javascript:alert(1))');
  });

  it('links a bare https URL without its trailing full stop, in a new tab', () => {
    const a = html('See https://a.com/x.').querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://a.com/x');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
    expect(a.textContent).toBe('https://a.com/x');
  });

  it('links a markdown link to its https target with its label', () => {
    const a = html('Read [the policy](https://a.com/p) first.').querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://a.com/p');
    expect(a.textContent).toBe('the policy');
  });

  it('links a markdown mailto: link to the address, without opening a new tab', () => {
    const a = html('Email [support@a.com](mailto:support@a.com) today.').querySelector('a')!;
    expect(a.getAttribute('href')).toBe('mailto:support@a.com');
    expect(a.textContent).toBe('support@a.com');
    expect(a.hasAttribute('target')).toBe(false);
  });

  it('makes no link for a mailto: target that carries a URL scheme after it', () => {
    const div = html('[x](mailto:javascript:alert(1))');
    expect(div.querySelector('a')).toBeNull();
  });

  it('links a markdown tel: link, also inside bold text, without opening a new tab', () => {
    const a = html('Call **[+1 (503) 555-0142](tel:+15035550142)** today.').querySelector('strong a')!;
    expect(a.getAttribute('href')).toBe('tel:+15035550142');
    expect(a.textContent).toBe('+1 (503) 555-0142');
    expect(a.hasAttribute('target')).toBe(false);
  });

  it('makes no link for a tel: target holding anything but a number', () => {
    expect(html('[x](tel:javascript:alert(1))').querySelector('a')).toBeNull();
  });

  it('renders bold and inline code', () => {
    const div = html('It is **30 days** with code `REFUND30`.');
    expect(div.querySelector('strong')!.textContent).toBe('30 days');
    expect(div.querySelector('code')!.textContent).toBe('REFUND30');
  });

  it('renders - and 1. lines as lists and blank lines as paragraphs', () => {
    const div = html('Options:\n\n- one\n- two\n\n1. first\n2. second');
    expect(div.querySelectorAll('p')).toHaveLength(1);
    expect([...div.querySelectorAll('ul > li')].map((l) => l.textContent)).toEqual(['one', 'two']);
    expect([...div.querySelectorAll('ol > li')].map((l) => l.textContent)).toEqual(['first', 'second']);
  });

  it('keeps single line breaks inside a paragraph', () => {
    const div = html('line one\nline two');
    expect(div.querySelectorAll('p br')).toHaveLength(1);
  });
  it('shows a fenced code block as one pre block, keeping its blank lines and indentation', () => {
    const code = 'def f():\n    return 1\n\nprint(f())';
    const div = html('Example:\n\n```python\n' + code + '\n```\n\nDone.');
    const pres = div.querySelectorAll('pre > code');
    expect(pres).toHaveLength(1);
    expect(pres[0]!.textContent).toBe(code);
    expect(div.textContent).not.toContain('```');
    expect(Array.from(div.querySelectorAll('p')).map((p) => p.textContent)).toEqual(['Example:', 'Done.']);
  });

  it('shows a fence that starts right after a line of text as code', () => {
    const div = html('Example:\n```bash\npip install acruxcore\n```');
    expect(div.querySelector('pre > code')!.textContent).toBe('pip install acruxcore');
    expect(div.querySelector('p')!.textContent).toBe('Example:');
  });

  it('shows the rest of an answer as code while its closing fence has not streamed in yet', () => {
    const div = html('Run:\n\n```bash\nnpm install @acruxcoreai/sdk');
    expect(div.querySelector('pre > code')!.textContent).toBe('npm install @acruxcoreai/sdk');
  });

  it('keeps HTML inside a code block as text', () => {
    const div = html('```html\n<script>alert(1)</script>\n```');
    expect(div.querySelector('script')).toBeNull();
    expect(div.querySelector('pre > code')!.textContent).toBe('<script>alert(1)</script>');
  });

  it('links a markdown link inside bold text, keeping it bold (issue #904)', () => {
    const div = html('Email **[support@acruxcore.com](mailto:support@acruxcore.com)** now.');
    const a = div.querySelector('strong a');
    expect(a?.getAttribute('href')).toBe('mailto:support@acruxcore.com');
    expect(a?.textContent).toBe('support@acruxcore.com');
    expect(div.textContent).toBe('Email support@acruxcore.com now.');
  });

  it('keeps a javascript: link inside bold text as plain bold text', () => {
    const div = html('**[x](javascript:alert(1))**');
    expect(div.querySelector('a')).toBeNull();
    expect(div.querySelector('strong')!.textContent).toBe('[x](javascript:alert(1))');
  });

  describe('pipe tables', () => {
    const answer = [
      'Here are the bikes we have in stock with a medium frame and under $800:',
      '',
      '| Model | Type | Price | In Stock | Colour |',
      '|---|---|---|---|---|',
      '| **Alder Commute** | Hybrid | $649 | 3 | Navy |',
      '| **Moraine Ridge** | Mountain | $749 | 2 | Teal |',
      '',
      'Both are available now! Come by the shop in Millbrook to take a look.',
    ].join('\n');

    function cells(row: Element, tag: 'th' | 'td'): string[] {
      return Array.from(row.querySelectorAll(tag)).map((c) => c.textContent ?? '');
    }

    it('renders a header row and body rows, with no separator row as text', () => {
      const div = html(answer);
      const table = div.querySelector('table')!;
      expect(table).not.toBeNull();
      const head = table.querySelectorAll('thead > tr');
      expect(head).toHaveLength(1);
      expect(cells(head[0]!, 'th')).toEqual(['Model', 'Type', 'Price', 'In Stock', 'Colour']);
      const body = table.querySelectorAll('tbody > tr');
      expect(body).toHaveLength(2);
      expect(cells(body[0]!, 'td')).toEqual(['Alder Commute', 'Hybrid', '$649', '3', 'Navy']);
      expect(cells(body[1]!, 'td')).toEqual(['Moraine Ridge', 'Mountain', '$749', '2', 'Teal']);
      for (const row of body) expect(row.querySelector('td:first-child > strong')).not.toBeNull();
      expect(div.textContent).not.toContain('|');
      expect(div.textContent).not.toContain('---');
      expect(Array.from(div.querySelectorAll('p')).map((p) => p.textContent)).toEqual([
        'Here are the bikes we have in stock with a medium frame and under $800:',
        'Both are available now! Come by the shop in Millbrook to take a look.',
      ]);
    });

    it('keeps pipe lines with no separator row as line 2 as a paragraph', () => {
      const div = html('| a | b |\n| c | d |');
      expect(div.querySelector('table')).toBeNull();
      expect(div.querySelector('p')!.textContent).toBe('| a | b || c | d |');
    });

    it('puts cell text in as text, never as HTML', () => {
      const div = html('| a | b |\n|---|---|\n| <img src=x onerror=alert(1)> | <script>x</script> |');
      expect(div.querySelector('table')).not.toBeNull();
      expect(div.querySelector('img, script')).toBeNull();
      expect(div.querySelector('tbody td')!.textContent).toBe('<img src=x onerror=alert(1)>');
    });

    it('pads short rows and truncates long rows to the header width', () => {
      const div = html('| a | b | c |\n|---|---|---|\n| 1 |\n| 1 | 2 | 3 | 4 | 5 |');
      const rows = div.querySelectorAll('tbody > tr');
      expect(cells(rows[0]!, 'td')).toEqual(['1', '', '']);
      expect(cells(rows[1]!, 'td')).toEqual(['1', '2', '3']);
    });

    it('accepts rows without leading and trailing pipes', () => {
      const div = html('a | b\n--- | ---\n1 | 2');
      expect(cells(div.querySelector('thead > tr')!, 'th')).toEqual(['a', 'b']);
      expect(cells(div.querySelector('tbody > tr')!, 'td')).toEqual(['1', '2']);
    });

    it('accepts alignment colons in the separator row', () => {
      const div = html('| a | b | c |\n|:---|:---:|---:|\n| 1 | 2 | 3 |');
      expect(cells(div.querySelector('thead > tr')!, 'th')).toEqual(['a', 'b', 'c']);
      expect(cells(div.querySelector('tbody > tr')!, 'td')).toEqual(['1', '2', '3']);
    });
  });
});
