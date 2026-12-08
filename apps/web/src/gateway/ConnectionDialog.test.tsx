// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import { ConnectionDialog } from './ConnectionDialog';

const NOTE = 'Add a model on this key, then test it again.';

function res(body: unknown, status = 200): Response {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) } as unknown as Response;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * Opens the dialog, saves a new key, and answers the save with `saved` and the plan with `plan`.
 * @returns The fetch mock.
 */
async function saveKey(
  plan: 'none' | 'free' | 'own_key' | 'loading',
  saved: { verifyError: string | null; verifyNote: string | null; verifiedAt?: string | null },
) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    // `loading`: the plan request never answers, as while the plan is still on its way.
    if (url === '/api/v1/plan') return plan === 'loading' ? new Promise<Response>(() => {}) : res({ plan });
    if (url === '/api/v1/gateway/connections' && init?.method === 'POST') {
      return res({ id: 'c1', provider: 'openai', label: 'Mine', keyLastFour: 'AB12', managed: false, verifiedAt: null, config: {}, ...saved }, 201);
    }
    return res([]);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <ConnectionDialog open onOpenChange={vi.fn()} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  // The plan decides what the toast says, so give it time to load first.
  await new Promise((r) => setTimeout(r, 50));
  fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'Mine' } });
  fireEvent.change(screen.getByLabelText('Provider API key'), { target: { value: 'sk-mine-0000000AB12' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create credential' }));
  return fetchMock;
}

describe('ConnectionDialog key test result', () => {
  it('shows "could not test yet" as a neutral note, not a failed test', async () => {
    await saveKey('free', { verifyError: null, verifyNote: NOTE });
    expect(await screen.findByText(`Credential created. ${NOTE}`)).toBeTruthy();
    expect(screen.queryByText(/key test failed/)).toBeNull();
  });

  it('still reports a key the provider refused', async () => {
    await saveKey('free', { verifyError: '401 Incorrect API key provided', verifyNote: null });
    expect(await screen.findByText('Credential saved, but the key test failed: 401 Incorrect API key provided')).toBeTruthy();
  });

  it('says nothing about the key test on a server without free models', async () => {
    await saveKey('none', { verifyError: null, verifyNote: NOTE });
    expect(await screen.findByText('Credential created')).toBeTruthy();
    expect(screen.queryByText(new RegExp(NOTE))).toBeNull();
    expect(screen.queryByText(/key test failed/)).toBeNull();
  });

  it('reports the key test while the plan is still loading, as for a free team', async () => {
    await saveKey('loading', { verifyError: null, verifyNote: NOTE });
    expect(await screen.findByText(`Credential created. ${NOTE}`)).toBeTruthy();
  });

  it('still reports a refused key on a server without free models', async () => {
    await saveKey('none', { verifyError: '401 Incorrect API key provided', verifyNote: null });
    expect(await screen.findByText('Credential saved, but the key test failed: 401 Incorrect API key provided')).toBeTruthy();
  });

  it('on the free plan, says a key that passed its test lifts the limits only for what runs on it', async () => {
    await saveKey('free', { verifyError: null, verifyNote: null, verifiedAt: '2026-12-05T10:00:00Z' });
    expect(
      await screen.findByText(
        'Credential created. Your key works. Assistants and knowledge bases on it have no limits. Move the ones on the free models from Credentials.',
      ),
    ).toBeTruthy();
  });

  it('says nothing about limits for a working key on a team already unlocked', async () => {
    await saveKey('own_key', { verifyError: null, verifyNote: null, verifiedAt: '2026-12-05T10:00:00Z' });
    expect(await screen.findByText('Credential created')).toBeTruthy();
    expect(screen.queryByText(/limits are off/)).toBeNull();
  });
});
