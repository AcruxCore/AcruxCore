// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PlanStatus } from '@/api';
import { EndQuotaButton } from './EndQuotaButton';
import { makePlan } from './test-plan';

afterEach(cleanup);

function renderButton(plan: PlanStatus | null) {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <EndQuotaButton plan={plan} />
    </MemoryRouter>,
  );
}

describe('EndQuotaButton', () => {
  it('links to Credentials and stays still under 80%', () => {
    renderButton(makePlan('free'));
    const link = screen.getByRole('link', { name: 'End limited quota' });
    expect(link.getAttribute('href')).toBe('/gateway/connections');
    expect(screen.getByTestId('end-quota').getAttribute('data-pulse')).toBe('false');
  });

  it('pulses near a limit', () => {
    renderButton(makePlan('free', { usage: { answersThisMonth: 95, websitePages: 0, documents: 0, spreadsheetFiles: 0, spreadsheetBytes: 0 } }));
    expect(screen.getByTestId('end-quota').getAttribute('data-pulse')).toBe('true');
  });

  it('is not shown when nothing uses the free models, or before the plan loads', () => {
    renderButton(makePlan('own_key', { basesOnFreeModel: 0 }));
    expect(screen.queryByTestId('end-quota')).toBeNull();
    cleanup();
    renderButton(null);
    expect(screen.queryByTestId('end-quota')).toBeNull();
  });
});
