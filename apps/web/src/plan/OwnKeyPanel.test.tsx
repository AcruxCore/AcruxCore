// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/auth/AuthContext';
import type { PlanStatus, ProviderConnection } from '@/api';
import { ConnectionsPage } from '@/gateway/ConnectionsPage';
import { ToastProvider } from '@/ui';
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

const OWN = { id: 'c-own', provider: 'openai_compatible' as const, label: 'OpenRouter' };

function ownKey(verified: boolean): ProviderConnection {
  return {
    id: 'c-own',
    provider: 'openai_compatible',
    label: 'OpenRouter',
    keyLastFour: 'AB12',
    config: { base_url: 'https://openrouter.ai/api/v1' },
    managed: false,
    verifiedAt: verified ? '2026-12-04T10:00:00.000Z' : null,
    verifyError: null,
    createdBy: 'u',
    createdAt: '2026-12-04T10:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
  };
}

/**
 * Stubs the API the Credentials page calls, recording every request with its body. `plan` is
 * read on every `GET /plan`, so a test can change what the next refresh returns.
 */
function stubApi(opts: {
  plan: () => PlanStatus;
  connections?: ProviderConnection[];
  role?: string;
  moveError?: { code: string; message: string };
  onMove?: () => void;
}) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: opts.role ?? 'owner' });
      if (url === '/api/v1/plan') return res(opts.plan());
      if (url === '/api/v1/onboarding') return res({ credential: true, model: false, apiKey: false, firstRequest: false });
      if (url === '/api/v1/gateway/connections' && method === 'GET') return res(opts.connections ?? []);
      if (url === '/api/v1/gateway/connections' && method === 'POST') return res(ownKey(true), 201);
      if (url === '/api/v1/gateway/models') return res([FREE_CHAT]);
      if (url === '/api/v1/plan/move-assistants') {
        if (opts.moveError) return res({ error: opts.moveError }, 400);
        opts.onMove?.();
        return res({ model: { id: 'm-new', publicName: 'deepseek/deepseek-v4-flash', upstreamModel: 'deepseek/deepseek-v4-flash' }, movedAgentIds: ['a1', 'a2'] });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }),
  );
  return calls;
}

function renderPage(path = '/gateway/connections') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/gateway/connections" element={<ConnectionsPage />} />
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Waits until the plan has been read, so an absent panel is not a loading artefact. */
async function planLoaded() {
  await screen.findByRole('heading', { name: 'Credentials' });
  await new Promise((r) => setTimeout(r, 30));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('OwnKeyPanel on the Credentials page', () => {
  it('on the free plan says what an own key gives and costs, and lists the OpenRouter steps', async () => {
    stubApi({ plan: () => makePlan('free') });
    renderPage();
    const panel = await screen.findByTestId('own-key-panel');
    expect(panel.textContent).toContain('Your own key removes the page, document and spreadsheet limits.');
    expect(panel.textContent).toContain('You pay your provider directly for what you use. We add nothing.');
    expect(panel.textContent).toContain('Its free models allow about 50 requests a day until $10 of credit is bought');
    expect(screen.getByTestId('own-key-steps').textContent).toBe(
      "Create an account at openrouter.ai.Create a key on OpenRouter's Keys page.Click Add an OpenRouter key and paste the key.",
    );
  });

  it('"Add an OpenRouter key" opens the form on OpenRouter and saves an OpenRouter credential', async () => {
    const calls = stubApi({ plan: () => makePlan('free') });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add an OpenRouter key' }));
    expect((await screen.findByLabelText('Base URL') as HTMLInputElement).value).toBe('https://openrouter.ai/api/v1');
    expect((screen.getByLabelText('Label') as HTMLInputElement).value).toBe('OpenRouter');

    fireEvent.change(screen.getByLabelText('Provider API key'), { target: { value: 'sk-or-v1-0000AB12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create credential' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.url === '/api/v1/gateway/connections')?.body).toEqual({
        provider: 'openai_compatible',
        label: 'OpenRouter',
        apiKey: 'sk-or-v1-0000AB12',
        config: { base_url: 'https://openrouter.ai/api/v1' },
      }),
    );
  });

  it('"New credential" still opens an empty form after the OpenRouter one was cancelled', async () => {
    stubApi({ plan: () => makePlan('free') });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add an OpenRouter key' }));
    await screen.findByLabelText('Base URL');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByLabelText('Provider API key')).toBeNull());

    fireEvent.click(screen.getAllByRole('button', { name: 'New credential' })[0]);
    expect((await screen.findByLabelText('Label') as HTMLInputElement).value).toBe('');
    expect(screen.queryByLabelText('Base URL')).toBeNull();
  });

  it('points a team with an untested key at Test key before it adds another', async () => {
    stubApi({ plan: () => makePlan('free'), connections: [ownKey(false)] });
    renderPage();
    expect((await screen.findByTestId('own-key-untested')).textContent).toContain('You already saved a key: OpenRouter');
    expect(screen.getByRole('button', { name: 'Test key' })).toBeTruthy();
  });

  it('tells a member who cannot add keys to ask an owner or admin', async () => {
    stubApi({ plan: () => makePlan('free'), role: 'editor' });
    renderPage();
    expect((await screen.findByTestId('own-key-panel')).textContent).toContain('Only a team owner or admin can add a key. Ask one of them.');
    expect(screen.queryByRole('button', { name: 'Add an OpenRouter key' })).toBeNull();
  });

  it('with a working OpenRouter key, moves the assistants and keeps "Done" after the plan refresh', async () => {
    let agents = 2;
    const calls = stubApi({
      plan: () => makePlan('own_key', { agentsOnFreeModel: agents, ownConnection: OWN }),
      connections: [ownKey(true)],
      onMove: () => {
        agents = 0;
      },
    });
    renderPage();
    expect((await screen.findByTestId('move-model')).textContent).toBe('deepseek/deepseek-v4-flash');
    expect(screen.queryByTestId('own-key-panel')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Move my assistants to my own model' }));
    expect((await screen.findByTestId('move-done')).textContent).toContain('2 assistants now answer on deepseek/deepseek-v4-flash');
    expect(calls.find((c) => c.url === '/api/v1/plan/move-assistants')?.body).toEqual({ connectionId: 'c-own', upstreamModel: 'deepseek/deepseek-v4-flash' });
    // The move marks the plan stale; the refresh says 0 agents, and the message must stay.
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/v1/plan').length).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByTestId('move-done')).toBeTruthy();
  });

  it('shows why the move was refused, and moves nothing', async () => {
    stubApi({
      plan: () => makePlan('own_key', { agentsOnFreeModel: 2, ownConnection: OWN }),
      connections: [ownKey(true)],
      moveError: { code: 'MODEL_NOT_FOUND', message: 'That model is not on this key. Pick one from the list.' },
    });
    renderPage();
    await screen.findByTestId('move-model');
    fireEvent.click(screen.getByRole('button', { name: 'Move my assistants to my own model' }));
    expect((await screen.findByRole('alert')).textContent).toBe('That model is not on this key. Pick one from the list.');
    expect(screen.queryByTestId('move-done')).toBeNull();
  });

  it('shows nothing for an own-key team with no assistant on the free model', async () => {
    stubApi({ plan: () => makePlan('own_key', { ownConnection: OWN }), connections: [ownKey(true)] });
    renderPage();
    await planLoaded();
    expect(screen.queryByTestId('own-key-panel')).toBeNull();
    expect(screen.queryByTestId('own-key-move')).toBeNull();
  });

  it('offers the move on a server whose free models are gone, when assistants still use them', async () => {
    stubApi({ plan: () => makePlan('none', { agentsOnFreeModel: 2, ownConnection: OWN }), connections: [ownKey(true)] });
    renderPage();
    expect(await screen.findByRole('button', { name: 'Move my assistants to my own model' })).toBeTruthy();
    const text = screen.getByTestId('move-assistants').textContent ?? '';
    expect(text).toContain('stop working until');
    expect(text).not.toContain('monthly limit');
  });

  it('asks for a key first when free models are gone and the team has none', async () => {
    stubApi({ plan: () => makePlan('none', { agentsOnFreeModel: 2 }) });
    renderPage();
    expect((await screen.findByTestId('own-key-move')).textContent).toContain('Add your own key with New credential');
    expect(screen.queryByRole('button', { name: 'Move my assistants to my own model' })).toBeNull();
  });

  it('shows nothing on a server with no free models and no assistants on them', async () => {
    stubApi({ plan: () => makePlan('none') });
    renderPage();
    await planLoaded();
    expect(screen.queryByTestId('own-key-panel')).toBeNull();
    expect(screen.queryByTestId('own-key-move')).toBeNull();
  });
});
