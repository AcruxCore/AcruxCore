// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { PricingPage } from './PricingPage';

afterEach(cleanup);

function renderPage() {
  return render(
    <MemoryRouter>
      <PricingPage />
    </MemoryRouter>,
  );
}

describe('PricingPage free plan', () => {
  it('shows both free cards with the answer allowance', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Free: start on our models' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Free: with your own key' })).toBeTruthy();
    expect(screen.getByText('100 answers a month')).toBeTruthy();
  });

  it('names decision models the way the agent builder labels them', () => {
    renderPage();
    expect(screen.getByText('Rerank and decision models')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/decider/i);
  });

  it('keeps the Self-hosted and Enterprise cards', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Self-hosted' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Enterprise' })).toBeTruthy();
  });

  it('says how to unlock, in the same words as the product', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'How to unlock' })).toBeTruthy();
    expect(screen.getByText(/Unlock with your own key button in the dashboard/)).toBeTruthy();
    expect(screen.getByText(/about 50 requests a day until \$10 of credit is bought/)).toBeTruthy();
  });

  it('answers the three free-plan questions', () => {
    renderPage();
    for (const q of [
      'What happens when I reach a free limit?',
      'Do I need an API key?',
      'Is a paid plan coming?',
    ]) {
      expect(screen.getByRole('heading', { name: q })).toBeTruthy();
    }
  });
});
