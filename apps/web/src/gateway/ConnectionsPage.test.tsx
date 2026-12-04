// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/auth/AuthContext';
import { ToastProvider } from '@/ui';
import { ConnectionsPage } from './ConnectionsPage';

function res(body: unknown): Response {
  return { status: 200, ok: true, text: async () => JSON.stringify(body) } as unknown as Response;
}

const base = { config: {}, createdBy: 'u', createdAt: '2026-12-04T10:00:00Z', updatedAt: '2026-12-04T10:00:00Z' };
const CONNECTIONS = [
  { ...base, id: 'c-free', provider: 'openai_compatible', label: 'Free models', keyLastFour: 'free', managed: true, verifiedAt: null },
  { ...base, id: 'c-bad', provider: 'openai', label: 'Untested key', keyLastFour: 'AB12', managed: false, verifiedAt: null },
  { ...base, id: 'c-ok', provider: 'anthropic', label: 'Working key', keyLastFour: 'CD34', managed: false, verifiedAt: '2026-12-04T10:00:00Z' },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderWithPlan(plan: 'none' | 'free' | 'own_key') {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'owner' });
    if (url === '/api/v1/gateway/connections') return res(CONNECTIONS);
    if (url === '/api/v1/onboarding') return res({ credential: true, model: false, apiKey: false, firstRequest: false });
    if (url === '/api/v1/gateway/models') return res([]);
    if (url === '/api/v1/plan') return res({ plan });
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <AuthProvider>
            <ConnectionsPage />
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return fetchMock;
}

describe('ConnectionsPage', () => {
  it('marks the free models\' credential "Free" with no edit or delete, and flags a key that never passed its test', async () => {
    renderWithPlan('free');
    const free = (await screen.findByText('Free models')).closest('li')!;
    expect(within(free).getByText('Free')).toBeTruthy();
    expect(within(free).queryByRole('button')).toBeNull();
    expect(within(free).queryByText('Not verified')).toBeNull();

    const untested = screen.getByText('Untested key').closest('li')!;
    expect(await within(untested).findByText('Not verified')).toBeTruthy();
    expect(within(untested).getByRole('button', { name: 'Test key' })).toBeTruthy();
    expect(within(untested).getByRole('button', { name: 'Edit' })).toBeTruthy();

    const working = screen.getByText('Working key').closest('li')!;
    expect(within(working).queryByText('Not verified')).toBeNull();
    expect(within(working).queryByRole('button', { name: 'Test key' })).toBeNull();
  });

  it('on a server without free models, flags no key as untested and offers no key test', async () => {
    const fetchMock = renderWithPlan('none');
    const untested = (await screen.findByText('Untested key')).closest('li')!;
    // Wait until the plan has been read and rendered, so the absence is not a loading artefact.
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === '/api/v1/plan')).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(within(untested).queryByText('Not verified')).toBeNull();
    expect(within(untested).queryByRole('button', { name: 'Test key' })).toBeNull();
    expect(within(untested).getByRole('button', { name: 'Edit' })).toBeTruthy();
  });
});
