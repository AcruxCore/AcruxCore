// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentDevelopmentPage } from './AgentDevelopmentPage';
import { AGENT_DEVELOPMENT_FAQ, agentDevelopmentFaqStructuredData } from '../agent-development-faq';
import { SUPPORT_EMAIL } from '../marketing-chrome';

afterEach(cleanup);

function renderPage() {
  return render(
    <MemoryRouter>
      <AgentDevelopmentPage />
    </MemoryRouter>,
  );
}

describe('AgentDevelopmentPage', () => {
  it('names the page query in its h1', () => {
    renderPage();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.textContent?.toLowerCase()).toContain('ai agent development services');
  });

  it('shows every question and puts each one in the FAQ structured data', () => {
    renderPage();
    const data = JSON.parse(agentDevelopmentFaqStructuredData()) as { mainEntity: Array<{ name: string }> };
    for (const item of AGENT_DEVELOPMENT_FAQ) {
      expect(screen.getByRole('heading', { name: item.question })).toBeTruthy();
    }
    expect(data.mainEntity.map((q) => q.name)).toEqual(AGENT_DEVELOPMENT_FAQ.map((i) => i.question));
  });

  it('asks for a project by email and publishes no price', () => {
    renderPage();
    const mail = document.querySelector(`a[href^="mailto:${SUPPORT_EMAIL}"]`);
    expect(mail).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\$\d/);
  });
});
