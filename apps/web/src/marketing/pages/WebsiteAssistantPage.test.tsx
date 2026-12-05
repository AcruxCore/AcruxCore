// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { WebsiteAssistantPage } from './WebsiteAssistantPage';
import { SETUP_STEPS } from '../website-assistant';
import { WEBSITE_ASSISTANT_FAQ, websiteAssistantFaqStructuredData } from '../website-assistant-faq';
import { ROUTES } from '../entry-prerender';

afterEach(cleanup);

function renderPage() {
  return render(
    <MemoryRouter>
      <WebsiteAssistantPage />
    </MemoryRouter>,
  );
}

describe('WebsiteAssistantPage', () => {
  it('names the page query in its h1', () => {
    renderPage();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.textContent?.toLowerCase()).toContain('ai chatbot for your website');
  });

  it('shows every setup step and every question', () => {
    renderPage();
    for (const step of SETUP_STEPS) expect(screen.getByRole('heading', { name: step.title })).toBeTruthy();
    for (const item of WEBSITE_ASSISTANT_FAQ) expect(screen.getByRole('heading', { name: item.question })).toBeTruthy();
  });

  it('gives every screenshot a description', () => {
    renderPage();
    const shots = Array.from(document.querySelectorAll('img[src^="/img/website-assistant/"]'));
    expect(shots.length).toBeGreaterThanOrEqual(4);
    for (const img of shots) expect(img.getAttribute('alt')?.length ?? 0).toBeGreaterThan(40);
  });
});

describe('/website-assistant structured data', () => {
  it('carries the questions the page shows, and the route emits it', () => {
    const data = JSON.parse(websiteAssistantFaqStructuredData()) as { mainEntity: Array<{ name: string }> };
    expect(data.mainEntity.map((q) => q.name)).toEqual(WEBSITE_ASSISTANT_FAQ.map((q) => q.question));
    const route = ROUTES.find((r) => r.path === '/website-assistant');
    expect(route?.structuredData).toBe(websiteAssistantFaqStructuredData());
  });
});
