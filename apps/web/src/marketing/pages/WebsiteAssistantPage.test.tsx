// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { WebsiteAssistantPage } from './WebsiteAssistantPage';
import { SETUP_STEPS } from '../website-assistant';
import { WEBSITE_ASSISTANT_FAQ, websiteAssistantFaqStructuredData } from '../website-assistant-faq';
import { ROUTES } from '../entry-prerender';
import { WEBSITE_SIGNUP_PATH } from '../website-assistant-chrome';
import { HandoverDemo } from '../handover-demo';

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

describe('WebsiteAssistantPage as a landing page', () => {
  it('sends every sign-up button to the website setup', () => {
    renderPage();
    const signups = Array.from(document.querySelectorAll('a[href^="/signup"]'));
    expect(signups.length).toBeGreaterThanOrEqual(3);
    for (const link of signups) expect(link.getAttribute('href')).toBe(WEBSITE_SIGNUP_PATH);
    expect(WEBSITE_SIGNUP_PATH).toBe('/signup?next=%2Fsetup%2Fwebsite');
  });

  it('links its own sections in the header, without the developer menus', () => {
    renderPage();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    for (const id of ['setup', 'live-chat', 'leads', 'free-plan', 'faq']) {
      expect(nav.querySelector(`a[href="/#${id}"], a[href="#${id}"]`)).toBeTruthy();
      expect(document.getElementById(id)).toBeTruthy();
    }
    expect(nav.textContent).not.toContain('LLMOps platform');
  });

  it('describes the hero animation in words, and prerenders the whole chat', () => {
    renderPage();
    expect(screen.getByRole('img', { name: /asks for a person/ })).toBeTruthy();
    // The prerendered HTML is the finished conversation, so a reader without
    // JavaScript sees every line, the handover included.
    const html = renderToString(<HandoverDemo />);
    expect(html).toContain('A person from the team will join shortly. Please wait here.');
    expect(html).toContain('Alex joined the chat');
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
