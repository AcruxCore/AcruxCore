// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_TAB_SLIDES, AgentTabSlider } from './agent-tab-slider';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const selected = (): string | null =>
  screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')?.textContent ?? null;

describe('AgentTabSlider', () => {
  it('has the dashboard’s four agent tabs, in its order', () => {
    expect(AGENT_TAB_SLIDES.map((s) => s.label)).toEqual(['Settings', 'Runs', 'Leads', 'Embed on website']);
  });

  it('ships a light and a dark file for every slide', () => {
    for (const s of AGENT_TAB_SLIDES) {
      for (const src of [s.shot.src, s.shot.darkSrc ?? '']) {
        expect(existsSync(join(__dirname, '../../public', src)), src).toBe(true);
      }
      expect(s.shot.alt.length).toBeGreaterThan(40);
    }
  });

  it('prerenders the first slide as the selected one, with every image in the HTML', () => {
    const html = renderToString(<AgentTabSlider />);
    expect(html).toContain(AGENT_TAB_SLIDES[0].caption);
    for (const s of AGENT_TAB_SLIDES) expect(html).toContain(s.shot.src);
  });

  it('advances by itself, and stops for good once a tab is picked', () => {
    vi.useFakeTimers();
    render(<AgentTabSlider intervalMs={1000} />);
    expect(selected()).toBe('Settings');
    act(() => vi.advanceTimersByTime(1000));
    expect(selected()).toBe('Runs');
    fireEvent.click(screen.getByRole('tab', { name: 'Embed on website' }));
    fireEvent.mouseLeave(screen.getByRole('tablist').parentElement as HTMLElement);
    act(() => vi.advanceTimersByTime(5000));
    expect(selected()).toBe('Embed on website');
    expect(screen.getByText(AGENT_TAB_SLIDES[3].caption)).toBeTruthy();
  });

  it('does not advance when the reader prefers reduced motion', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    render(<AgentTabSlider intervalMs={1000} />);
    expect(vi.getTimerCount()).toBe(0);
  });
});
