// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRunDemo } from './agent-run-demo';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AgentRunDemo', () => {
  it('prerenders the finished run', () => {
    // A reader without JavaScript, and a crawler, gets the prerendered HTML only.
    const html = renderToString(<AgentRunDemo />);
    for (const text of [
      'Order 20303 has not arrived yet',
      'query_help_desk_orders',
      'WHERE order_id = 20303',
      'search_help_desk_policies',
      'convert_currency',
      '1,775.29 SEK',
    ]) {
      expect(html).toContain(text);
    }
  });

  it('describes the run for screen readers', () => {
    render(<AgentRunDemo />);
    expect(screen.getByRole('img', { name: /SQL.*search.*convert_currency/i })).toBeTruthy();
  });

  it('starts no timers when the reader prefers reduced motion', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    render(<AgentRunDemo />);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('plays the run when motion is allowed', () => {
    vi.useFakeTimers();
    render(<AgentRunDemo />);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
  });
});
