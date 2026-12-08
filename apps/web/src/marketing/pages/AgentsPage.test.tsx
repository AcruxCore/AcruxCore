// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentsPage } from './AgentsPage';
import { AGENTS_FAQ, agentsFaqStructuredData } from '../agents-faq';
import { ROUTES } from '../entry-prerender';
import { FEATURES } from '../features';
import { WEBSITE_ASSISTANT_FAQ } from '../website-assistant-faq';
import { WEBSITE_ASSISTANT_PATH } from '../website-assistant';
import { DOCS } from '../marketing-chrome';
import { type FaqItem } from '../faq';

afterEach(cleanup);

function renderPage() {
  return render(
    <MemoryRouter>
      <AgentsPage />
    </MemoryRouter>,
  );
}

describe('AgentsPage', () => {
  it('names the page query in its h1', () => {
    renderPage();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.textContent?.toLowerCase()).toContain('ai agents');
  });

  it('shows every question', () => {
    renderPage();
    for (const item of AGENTS_FAQ) expect(screen.getByRole('heading', { name: item.question })).toBeTruthy();
  });

  it('states what an agent cannot do: client tools, and code on the free plan', () => {
    renderPage();
    const text = document.body.textContent ?? '';
    expect(text).toContain('HTTP tools');
    expect(text).toContain('your own provider key');
  });

  it('has every section the header could link to', () => {
    renderPage();
    for (const id of ['demo', 'run', 'knowledge', 'tools', 'code', 'trace', 'search', 'website', 'faq']) {
      expect(document.getElementById(id)).toBeTruthy();
    }
  });

  it('gives every screenshot a description', () => {
    renderPage();
    const shots = Array.from(document.querySelectorAll('img[src^="/img/"]'));
    expect(shots.length).toBeGreaterThanOrEqual(3);
    for (const img of shots) expect(img.getAttribute('alt')?.length ?? 0).toBeGreaterThan(40);
  });

  it('shows the hero run', () => {
    renderPage();
    expect(screen.getByRole('img', { name: /^An agent answers a question about order 20303/ })).toBeTruthy();
  });
  it('shows the agent page’s four tabs as a slider', () => {
    renderPage();
    const tabs = screen.getByRole('tablist', { name: 'Agent page tabs' });
    expect([...tabs.querySelectorAll('[role=tab]')].map((t) => t.textContent)).toEqual(['Settings', 'Runs', 'Leads', 'Embed on website']);
  });

  it('shows only the TypeScript, Python and curl samples', () => {
    expect(FEATURES.agents.code.map((v) => v.label)).toEqual(['TS', 'PY', 'CURL']);
  });
});

/** Every link target in one FAQ answer. */
function linksOf(item: FaqItem | undefined): string[] {
  return (item?.answer ?? []).flat().flatMap((part) => (typeof part === 'string' ? [] : [part.href ?? part.to ?? '']));
}

describe('agents and website assistant FAQs', () => {
  it('link the free plan question to the page that moves an agent to your key', () => {
    const item = AGENTS_FAQ.find((q) => q.question.includes('free plan'));
    expect(linksOf(item)).toContain(DOCS.moveToOwnKey);
  });

  it('each explain how the two connect, and link to the other page', () => {
    const agents = AGENTS_FAQ.find((q) => /connected/.test(q.question));
    const website = WEBSITE_ASSISTANT_FAQ.find((q) => /connected/.test(q.question));
    expect(linksOf(agents)).toContain(WEBSITE_ASSISTANT_PATH);
    expect(linksOf(website)).toContain('/features/agents');
  });
});

describe('/features/agents prerender', () => {
  it('has one route, with the agents meta and the FAQ JSON-LD', () => {
    const routes = ROUTES.filter((r) => r.path === '/features/agents');
    expect(routes).toHaveLength(1);
    expect(routes[0].title).toBe(FEATURES.agents.metaTitle);
    expect(routes[0].description).toBe(FEATURES.agents.metaDescription);
    expect(routes[0].structuredData).toBe(agentsFaqStructuredData());
  });

  it('carries the questions the page shows', () => {
    const data = JSON.parse(agentsFaqStructuredData()) as { mainEntity: Array<{ name: string }> };
    expect(data.mainEntity.map((q) => q.name)).toEqual(AGENTS_FAQ.map((q) => q.question));
  });

  it('still prerenders every other feature page', () => {
    for (const slug of Object.keys(FEATURES)) {
      expect(ROUTES.filter((r) => r.path === `/features/${slug}`)).toHaveLength(1);
    }
  });
});
