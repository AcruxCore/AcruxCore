// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PlanStatus } from '@/api';
import { PlanLimitsSection } from './PlanLimitsSection';
import { makePlan } from './test-plan';

afterEach(cleanup);

function renderSection(plan: PlanStatus, canManageTeam = false) {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <PlanLimitsSection plan={plan} canManageTeam={canManageTeam} />
    </MemoryRouter>,
  );
}

const text = () => screen.getByTestId('plan-limits').textContent ?? '';

describe('PlanLimitsSection', () => {
  it.each(['free', 'own_key', 'none'] as const)('shows the limits every team has on the %s plan', (kind) => {
    renderSection(makePlan(kind));
    const base = screen.getByTestId('plan-base-limits').textContent ?? '';
    expect(base).toContain('Pages per website1,000');
    expect(base).toContain('Files per upload20, up to 10 MB each');
    expect(base).toContain('Pages per PDFUp to 5,000');
    expect(base).toContain('Per spreadsheet base20 tables, 50 MB in total');
  });

  it('free plan: each limit with its usage, the refresh rule, the locks and the unlock button', () => {
    renderSection(makePlan('free'));
    const t = text();
    expect(t).toContain('Answers this month12 / 100');
    expect(t).toContain('Website pages37 / 200');
    expect(t).toContain('Documents2 / 20');
    expect(t).toContain('Pages per PDFUp to 50');
    expect(t).toContain('Spreadsheets1 / 5');
    expect(t).toContain('Spreadsheet space2 MB / 5 MB');
    expect(t).toContain('Websites refresh weekly or when you click. Daily refresh needs your own key.');
    expect(t).toContain('Rerank, decision models and other chat models need your own key.');
    expect(screen.getByRole('link', { name: 'Unlock with your own key' }).getAttribute('href')).toBe('/gateway/connections');
  });

  it('free plan: a null limit reads "No limit"', () => {
    const plan = makePlan('free');
    renderSection({ ...plan, limits: { ...plan.limits!, websitePages: null } });
    expect(text()).toContain('Website pages37 · No limit');
  });

  it('own key: says it is unlocked, and shows free answers only while an agent uses the free model', () => {
    renderSection(makePlan('own_key'), true);
    expect(text()).toContain('Unlocked with your own key: My OpenRouter (OpenAI-compatible).');
    expect(screen.queryByTestId('plan-free-answers')).toBeNull();
    expect(text()).not.toContain('Website pages');
    cleanup();

    renderSection(makePlan('own_key', { agentsOnFreeModel: 2 }), true);
    expect(screen.getByTestId('plan-free-answers').textContent).toContain('2 assistants still answer on our free model');
    expect(screen.getByTestId('plan-free-answers').textContent).toContain('12 / 100 this month');
    expect(screen.getByRole('link', { name: 'Move my assistants to my own model' }).getAttribute('href')).toBe('/gateway/connections');
  });

  it('no free models: says so, and only owners and admins see how to turn them on', () => {
    renderSection(makePlan('none'), false);
    expect(text()).toContain('This server has no free models. Every model uses your own provider key.');
    expect(screen.queryByTestId('plan-none-admin')).toBeNull();
    cleanup();

    renderSection(makePlan('none'), true);
    expect(screen.getByTestId('plan-none-admin').textContent).toBe(
      'To offer free models, set PLATFORM_OPENROUTER_API_KEY (see the self-hosting guide).',
    );
  });
});
