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
});
