// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatAnswer } from './ChatAnswer';

afterEach(cleanup);

describe('ChatAnswer', () => {
  it('turns a markdown link in the answer into a link that opens the page in a new tab', () => {
    render(<ChatAnswer text={'Email support.\n\nFor more, see the [security page](https://acruxcore.com/security).'} />);
    const a = screen.getByRole('link', { name: 'security page' });
    expect(a.getAttribute('href')).toBe('https://acruxcore.com/security');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(screen.getByTestId('chat-answer').textContent).not.toContain('](');
  });

  it('shows HTML from the answer as text', () => {
    render(<ChatAnswer text={'<img src=x onerror=alert(1)>'} />);
    expect(screen.getByTestId('chat-answer').querySelector('img')).toBeNull();
    expect(screen.getByTestId('chat-answer').textContent).toContain('<img src=x onerror=alert(1)>');
  });
});
