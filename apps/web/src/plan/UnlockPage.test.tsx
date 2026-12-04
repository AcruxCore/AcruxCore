// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/auth/AuthContext';
import type { PlanStatus, ProviderConnection } from '@/api';
import { UnlockPage } from './UnlockPage';
import { makePlan } from './test-plan';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

const FREE_CHAT = {
  id: 'm-free',
  publicName: 'free-chat',
  upstreamModel: 'deepseek/deepseek-v4-flash',
  kind: 'chat',
  managed: true,
  fallbacks: [],
};

function savedConnection(verified: boolean): ProviderConnection {
  return {
    id: 'c-own',
    provider: 'openai_compatible',
    label: 'OpenRouter',
    keyLastFour: 'AB12',
    config: { base_url: 'https://openrouter.ai/api/v1' },
    managed: false,
    verifiedAt: verified ? '2026-12-04T10:00:00.000Z' : null,
    verifyError: verified ? null : 'Provider returned 401: User not found',
    createdBy: 'u',
    createdAt: '2026-12-04T10:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
  };
}

/** Stubs the API the page calls, recording every request with its body. */
function stubApi(opts: {
  plan: PlanStatus;
  created?: ProviderConnection;
  role?: string;
  moveError?: { code: string; message: string };
  /** The team's key from before this visit; listed by GET /gateway/connections. */
  existing?: ProviderConnection;
  verifyResult?: { verified: boolean; error: string | null; note: string | null };
}) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: opts.role ?? 'owner' });
      if (url === '/api/v1/plan') return res(opts.plan);
      if (url === '/api/v1/gateway/connections' && method === 'GET') {
        return res([opts.existing, opts.created].filter((c): c is ProviderConnection => c !== undefined));
      }
      if (opts.existing && url === `/api/v1/gateway/connections/${opts.existing.id}/verify`) return res(opts.verifyResult);
      if (url === '/api/v1/gateway/connections' && method === 'POST') return res(opts.created, 201);
      if (url === '/api/v1/gateway/models') return res([FREE_CHAT]);
      if (url === '/api/v1/plan/move-assistants') {
        if (opts.moveError) return res({ error: opts.moveError }, 400);
        return res({ model: { id: 'm-new', publicName: 'deepseek/deepseek-v4-flash', upstreamModel: 'deepseek/deepseek-v4-flash' }, movedAgentIds: ['a1', 'a2'] });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }),
  );
  return calls;
}

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/unlock']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthProvider>
          <Routes>
            <Route path="/unlock" element={<UnlockPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Pastes a key into the form, which starts on OpenRouter, and saves it. */
async function saveKey() {
  const key = await screen.findByLabelText('Provider API key');
  fireEvent.change(key, { target: { value: 'sk-or-v1-0000AB12' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save and test the key' }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('UnlockPage', () => {
  it('says what unlocking gives and costs, and lists the OpenRouter steps', async () => {
    stubApi({ plan: makePlan('free') });
    renderPage();
    const page = await screen.findByTestId('unlock-page');
    expect(page.textContent).toContain('Your own key removes the page, document and spreadsheet limits.');
    expect(page.textContent).toContain('You pay your provider directly for what you use. We add nothing.');
    expect(screen.getByTestId('unlock-steps').textContent).toBe(
      'Create an account at openrouter.ai.Create a key on OpenRouter\'s Keys page.Paste the key below and save it.',
    );
    expect(page.textContent).toContain('Its free models allow about 50 requests a day until $10 of credit is bought');
    // The form starts on OpenRouter, so a newcomer only pastes the key.
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('https://openrouter.ai/api/v1');
  });

  it('a key that fails its test shows the provider error and no move button', async () => {
    const calls = stubApi({ plan: makePlan('free', { agentsOnFreeModel: 2 }), created: savedConnection(false) });
    renderPage();
    await saveKey();
    const failed = await screen.findByTestId('unlock-verify-failed');
    expect(failed.textContent).toContain('Provider returned 401: User not found');
    expect(screen.queryByRole('button', { name: 'Move my assistants to my own model' })).toBeNull();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      provider: 'openai_compatible',
      label: 'OpenRouter',
      apiKey: 'sk-or-v1-0000AB12',
      config: { base_url: 'https://openrouter.ai/api/v1' },
    });
  });

  it('a verified OpenRouter key offers the free plan\'s own model, and the move sends it', async () => {
    const calls = stubApi({ plan: makePlan('free', { agentsOnFreeModel: 2 }), created: savedConnection(true) });
    renderPage();
    await saveKey();
    expect((await screen.findByTestId('unlock-verified')).textContent).toContain('Your key works.');
    expect((await screen.findByTestId('move-model')).textContent).toBe('deepseek/deepseek-v4-flash');
    expect(screen.getByTestId('move-assistants').textContent).not.toMatch(/\$\d/);
    expect(screen.getByRole('button', { name: 'Pick another model' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Move my assistants to my own model' }));
    expect((await screen.findByTestId('move-done')).textContent).toContain('2 assistants now answer on deepseek/deepseek-v4-flash');
    await waitFor(() =>
      expect(calls.find((c) => c.url === '/api/v1/plan/move-assistants')?.body).toEqual({ connectionId: 'c-own', upstreamModel: 'deepseek/deepseek-v4-flash' }),
    );
  });

  it('offers to test a key the team already saved, before the new-key form', async () => {
    const calls = stubApi({
      plan: makePlan('free', { agentsOnFreeModel: 2 }),
      existing: { ...savedConnection(false), verifyError: null },
      verifyResult: { verified: true, error: null, note: null },
    });
    renderPage();
    const existing = await screen.findByTestId('unlock-existing-key');
    expect(existing.textContent).toContain('OpenRouter');
    // The offer comes before the form for a new key.
    const keyField = screen.getByLabelText('Provider API key');
    expect(existing.compareDocumentPosition(keyField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Test your existing key' }));
    expect((await screen.findByTestId('unlock-verified')).textContent).toContain('Your key works.');
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/v1/gateway/connections/c-own/verify')).toBe(true);
    expect(await screen.findByRole('button', { name: 'Move my assistants to my own model' })).toBeTruthy();
  });

  it('does not offer a key test when the team has no key of its own', async () => {
    stubApi({ plan: makePlan('free') });
    renderPage();
    await screen.findByLabelText('Provider API key');
    expect(screen.queryByRole('button', { name: 'Test your existing key' })).toBeNull();
  });

  it('a member who cannot add keys is told to ask an owner or admin', async () => {
    stubApi({ plan: makePlan('free'), role: 'editor' });
    renderPage();
    expect((await screen.findByTestId('unlock-part-3')).textContent).toContain('Only a team owner or admin can add a key. Ask one of them.');
    expect(screen.queryByLabelText('Provider API key')).toBeNull();
  });

  it('shows why the move was refused, and moves nothing', async () => {
    stubApi({
      plan: makePlan('free', { agentsOnFreeModel: 2 }),
      created: savedConnection(true),
      moveError: { code: 'MODEL_NOT_FOUND', message: 'That model is not on this key. Pick one from the list.' },
    });
    renderPage();
    await saveKey();
    await screen.findByTestId('move-model');
    fireEvent.click(screen.getByRole('button', { name: 'Move my assistants to my own model' }));
    expect((await screen.findByRole('alert')).textContent).toBe('That model is not on this key. Pick one from the list.');
    expect(screen.queryByTestId('move-done')).toBeNull();
  });

  it('offers the move on a server whose free models are gone, when assistants still use them', async () => {
    stubApi({
      plan: makePlan('none', { agentsOnFreeModel: 2, ownConnection: { id: 'c-own', provider: 'openai_compatible', label: 'OpenRouter' } }),
      existing: savedConnection(true),
    });
    renderPage();
    expect(await screen.findByTestId('unlock-part-4')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Move my assistants to my own model' })).toBeTruthy();
    const text = screen.getByTestId('move-assistants').textContent ?? '';
    expect(text).toContain('stop working until');
    expect(text).not.toContain('content limits are off');
    expect(text).not.toContain('monthly limit');
  });

  it('asks for a key first when free models are gone and the team has none', async () => {
    stubApi({ plan: makePlan('none', { agentsOnFreeModel: 2 }) });
    renderPage();
    const step = await screen.findByTestId('unlock-part-4');
    expect(step.textContent).toContain('Add your own key under Credentials');
    expect(screen.queryByRole('button', { name: 'Move my assistants to my own model' })).toBeNull();
  });

  it('shows no move step on a server with no free models and no assistants on them', async () => {
    stubApi({ plan: makePlan('none') });
    renderPage();
    await screen.findByTestId('unlock-page');
    expect(screen.queryByTestId('unlock-part-4')).toBeNull();
  });

  it('shows a spinner, not a branch, until the plan arrives', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'owner' });
      return new Promise<Response>(() => {});
    }));
    renderPage();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('unlock-page')).toBeNull();
  });
});
