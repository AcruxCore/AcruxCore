// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { PlatformPage } from './PlatformPage';
import { ROUTES } from '../entry-prerender';
import { DEMO_VIDEO } from '../demo-video';
import { type FaqItem } from '../faq';
import { PLATFORM_PARTS, PLATFORM_PATH } from '../platform-parts';
import { PLATFORM_FAQ, platformFaqStructuredData } from '../platform-faq';
import { PART_SLIDES, PLATFORM_CODE, PLATFORM_HERO_SHOT, ROUND_TRIP_SLIDES } from '../platform-round-trip';
import { WEBSITE_ASSISTANT_PATH } from '../website-assistant';

afterEach(cleanup);

function renderPage() {
  return render(
    <MemoryRouter>
      <PlatformPage />
    </MemoryRouter>,
  );
}

/** Whether a path under `apps/web/public/` exists. Vitest runs from `apps/web`. */
function publicFile(path: string): boolean {
  return existsSync(resolve(process.cwd(), `public${path}`));
}

/** Every link target in one FAQ answer. */
function linksOf(item: FaqItem | undefined): string[] {
  return (item?.answer ?? []).flat().flatMap((part) => (typeof part === 'string' ? [] : [part.href ?? part.to ?? '']));
}

describe('PlatformPage', () => {
  it('says what the platform is in the hero', () => {
    renderPage();
    const hero = screen.getByRole('heading', { level: 1 }).parentElement?.textContent ?? '';
    expect(hero).toContain('open-source LLMOps platform');
    expect(screen.getByRole('img', { name: /^The ticket-router prompt in AcruxCore/ })).toBeTruthy();
  });

  it('has every section the page links to', () => {
    renderPage();
    for (const id of ['demo', 'round-trip', 'parts', 'code', 'open-source', 'faq']) {
      expect(document.getElementById(id)).toBeTruthy();
    }
  });

  it('shows the round trip in the order the demo films it', () => {
    renderPage();
    const tabs = screen.getByRole('tablist', { name: 'Steps of the round trip' });
    expect([...tabs.querySelectorAll('[role=tab]')].map((t) => t.textContent)).toEqual([
      'Trace',
      'Feedback',
      'Scores',
      'Promote',
      'Audit trail',
    ]);
  });

  it('shows the seven parts, each linking to its own page', () => {
    renderPage();
    const tabs = screen.getByRole('tablist', { name: 'Parts of the platform' });
    expect([...tabs.querySelectorAll('[role=tab]')].map((t) => t.textContent)).toEqual(PLATFORM_PARTS.map((p) => p.name));
    expect(PART_SLIDES.map((s) => s.link?.to)).toEqual(PLATFORM_PARTS.map((p) => `/features/${p.slug}`));
    expect(PART_SLIDES.find((s) => s.label === 'MCP server')?.link?.label).toBe('Explore MCP server');
    expect(PART_SLIDES.find((s) => s.label === 'Prompts')?.link?.label).toBe('Explore prompts');
  });

  it('gives every screenshot a description, and every file exists in light and dark', () => {
    renderPage();
    const shots = Array.from(document.querySelectorAll('img[src^="/img/"]'));
    expect(shots.length).toBeGreaterThanOrEqual(ROUND_TRIP_SLIDES.length + PART_SLIDES.length + 1);
    for (const img of shots) expect(img.getAttribute('alt')?.length ?? 0).toBeGreaterThan(40);
    for (const shot of [PLATFORM_HERO_SHOT, ...ROUND_TRIP_SLIDES.map((s) => s.shot)]) {
      expect(publicFile(shot.src)).toBe(true);
      expect(shot.darkSrc && publicFile(shot.darkSrc)).toBe(true);
    }
  });

  it('plays the platform video, with its poster and captions on the site', () => {
    renderPage();
    const video = document.querySelector('#demo video');
    expect(video?.getAttribute('poster')).toBe(DEMO_VIDEO.poster);
    expect(video?.querySelector('source')?.getAttribute('src')).toBe(DEMO_VIDEO.url);
    expect(publicFile(DEMO_VIDEO.poster)).toBe(true);
    expect(publicFile(DEMO_VIDEO.captions)).toBe(true);
  });

  it('shows only the TypeScript, Python and curl samples', () => {
    expect(PLATFORM_CODE.map((v) => v.label)).toEqual(['TS', 'PY', 'CURL']);
  });

  it('shows every question', () => {
    renderPage();
    for (const item of PLATFORM_FAQ) expect(screen.getByRole('heading', { name: item.question })).toBeTruthy();
  });

  it('links the agents and website assistant pages from the FAQ', () => {
    const connected = PLATFORM_FAQ.find((q) => /agents and the website chat/.test(q.question));
    expect(linksOf(connected)).toEqual(expect.arrayContaining(['/features/agents', WEBSITE_ASSISTANT_PATH]));
  });

  it('sends a reader who does not write code to the website assistant', () => {
    const noCode = PLATFORM_FAQ.find((q) => /don’t write code/.test(q.question));
    expect(linksOf(noCode)).toContain(WEBSITE_ASSISTANT_PATH);
  });
});

describe('/platform prerender', () => {
  it('has one route, with the FAQ JSON-LD that carries the questions the page shows', () => {
    const routes = ROUTES.filter((r) => r.path === PLATFORM_PATH);
    expect(routes).toHaveLength(1);
    expect(routes[0].structuredData).toBe(platformFaqStructuredData());
    const data = JSON.parse(platformFaqStructuredData()) as { mainEntity: Array<{ name: string }> };
    expect(data.mainEntity.map((q) => q.name)).toEqual(PLATFORM_FAQ.map((q) => q.question));
  });

  it('lists the files the page is built from, so its sitemap date follows them', () => {
    const route = ROUTES.find((r) => r.path === PLATFORM_PATH);
    expect(route?.sourceFiles).toEqual(
      expect.arrayContaining(['src/marketing/platform-round-trip.ts', 'src/marketing/platform-faq.ts', 'src/marketing/shot-slider.tsx']),
    );
  });
});
