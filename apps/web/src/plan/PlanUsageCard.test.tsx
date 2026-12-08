// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PlanStatus } from '@/api';
import { PlanUsageCard } from './PlanUsageCard';
import { makePlan } from './test-plan';

afterEach(cleanup);

function renderCard(plan: PlanStatus) {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <PlanUsageCard plan={plan} />
    </MemoryRouter>,
  );
}

function rows(): string[] {
  return screen.queryAllByTestId('plan-usage-row').map((r) => r.textContent ?? '');
}

describe('PlanUsageCard', () => {
  it('shows each free limit with this month\'s usage and the unlock button', () => {
    renderCard(makePlan('free'));
    expect(rows()).toEqual(['Answers12 / 100 this month', 'Website pages37 / 200', 'Documents2 / 20', 'Spreadsheets1 / 5']);
    expect(screen.getByRole('link', { name: 'End limited quota' }).getAttribute('href')).toBe('/gateway/connections');
  });

  it('reads a null limit as "No limit"', () => {
    const plan = makePlan('free');
    renderCard({ ...plan, limits: { ...plan.limits!, documents: null } });
    expect(rows()).toContain('Documents2 · No limit');
  });

  it('shows the numbers the server sends, not the defaults', () => {
    const plan = makePlan('free');
    renderCard({ ...plan, limits: { ...plan.limits!, answersPerMonth: 2 } });
    expect(rows()[0]).toBe('Answers12 / 2 this month');
  });

  it('names the key, and shows a free count only while something still uses that free model', () => {
    renderCard(makePlan('own_key', { basesOnFreeModel: 0 }));
    expect(screen.getByTestId('plan-usage-card').textContent).toContain('Own key · My OpenRouter (OpenAI-compatible)');
    expect(rows()).toEqual([]);
    cleanup();

    renderCard(makePlan('own_key', { agentsOnFreeModel: 1, basesOnFreeModel: 0 }));
    expect(rows()).toEqual(['Answers12 / 100 this month']);
    cleanup();

    renderCard(makePlan('own_key', { basesOnFreeModel: 1 }));
    expect(rows()).toEqual(['Website pages37 / 200', 'Documents2 / 20']);
  });

  it('renders nothing when the server has no free models', () => {
    const { container } = renderCard(makePlan('none'));
    expect(container.innerHTML).toBe('');
  });
});
