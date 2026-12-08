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

const FREE_EMBED = {
  id: 'm-free-emb',
  publicName: 'free-embedding',
  upstreamModel: 'openai/text-embedding-3-small',
  kind: 'embedding',
  managed: true,
  fallbacks: [],
};

const OWN = { id: 'c-own', provider: 'openai_compatible' as const, label: 'OpenRouter' };

function ownKey(verified: boolean, openRouter = true): ProviderConnection {
  return {
    id: 'c-own',
    provider: openRouter ? 'openai_compatible' : 'openai',
    label: openRouter ? 'OpenRouter' : 'OpenAI',
    keyLastFour: 'AB12',
    config: openRouter ? { base_url: 'https://openrouter.ai/api/v1' } : {},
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
  embedTest?: { ok: true; dimensions: number } | { ok: false; error: string };
  chatTest?: { ok: true; latencyMs: number } | { ok: false; error: string };
  reindexing?: boolean;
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
      if (url === '/api/v1/gateway/models') return res([FREE_CHAT, FREE_EMBED]);
      if (url === '/api/v1/gateway/connections/c-own/models') return res({ ok: true, models: [{ id: 'gpt-5-nano' }, { id: 'gpt-5-mini' }] });
      if (url === '/api/v1/plan/test-chat-model') return res(opts.chatTest ?? { ok: true, latencyMs: 840 });
      if (url === '/api/v1/plan/test-embedding-model') return res(opts.embedTest ?? { ok: true, dimensions: 1536 });
      if (url === '/api/v1/plan/move-assistants') {
        if (opts.moveError) return res({ error: opts.moveError }, 400);
        opts.onMove?.();
        return res({
          model: { id: 'm-new', publicName: 'deepseek/deepseek-v4-flash', upstreamModel: 'deepseek/deepseek-v4-flash' },
          movedAgentIds: ['a1', 'a2'],
          embeddingModel: { id: 'm-emb', publicName: 'openai/text-embedding-3-small', upstreamModel: 'openai/text-embedding-3-small' },
          movedKnowledgeBaseIds: ['kb1'],
          reindexing: opts.reindexing ?? false,
        });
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
    expect(panel.textContent).toContain('Assistants and knowledge bases on your own key have no limits.');
    expect(panel.textContent).toContain('You pay your provider directly for what you use. We add nothing.');
    expect(panel.textContent).toContain('Its free models allow about 50 requests a day until $10 of credit is bought');
    expect(panel.textContent).toContain('Only a key that passes its test counts.');
    expect(panel.textContent).not.toContain('removes the limits');
    expect(screen.getByTestId('own-key-steps').textContent).toBe(
      "Create an account at openrouter.ai.Create a key on OpenRouter's Keys page.Click Add an OpenRouter key and paste the key.",
    );
    expect(screen.getByTestId('other-provider-steps').textContent).toBe(
      'Add your key with New credential.Under Move to my own key, pick a chat model, type an embedding model on your key and click Test.Click Move everything to my key.',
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

  it('with a working OpenRouter key, moves assistants and knowledge bases and keeps "Done" after the plan refresh', async () => {
    let agents = 2;
    let bases = 1;
    const calls = stubApi({
      plan: () => makePlan('own_key', { agentsOnFreeModel: agents, basesOnFreeModel: bases, ownConnection: OWN }),
      connections: [ownKey(true)],
      onMove: () => {
        agents = 0;
        bases = 0;
      },
    });
    renderPage();
    expect((await screen.findByTestId('move-model')).textContent).toBe('deepseek/deepseek-v4-flash');
    expect(screen.queryByTestId('own-key-panel')).toBeNull();
    expect(screen.getByTestId('move-assistants').textContent).toContain('nothing is indexed again');
    expect(screen.getByTestId('move-embedding-model').textContent).toBe('openai/text-embedding-3-small');

    fireEvent.click(screen.getByRole('button', { name: 'Move everything to my key' }));
    const done = (await screen.findByTestId('move-done')).textContent ?? '';
    expect(done).toContain('2 assistants now answer on deepseek/deepseek-v4-flash');
    expect(done).toContain('1 knowledge base now embeds on openai/text-embedding-3-small');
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
    fireEvent.click(screen.getByRole('button', { name: 'Move everything to my key' }));
    expect((await screen.findByRole('alert')).textContent).toBe('That model is not on this key. Pick one from the list.');
    expect(screen.queryByTestId('move-done')).toBeNull();
  });

  it('when everything was already moved elsewhere, a click reads the plan again and the card goes away', async () => {
    let moved = false;
    stubApi({
      plan: () => makePlan('own_key', moved ? { agentsOnFreeModel: 0, basesOnFreeModel: 0, ownConnection: OWN } : { agentsOnFreeModel: 1, basesOnFreeModel: 1, ownConnection: OWN }),
      connections: [ownKey(true)],
      moveError: { code: 'NOTHING_TO_MOVE', message: 'Nothing uses the free models that this key can take over.' },
      onMove: () => {
        moved = true;
      },
    });
    renderPage();
    await screen.findByTestId('move-model');
    moved = true;
    fireEvent.click(screen.getByRole('button', { name: 'Move everything to my key' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('move-nothing')).toBeTruthy());
  });

  it('says "it" for one assistant', async () => {
    stubApi({ plan: () => makePlan('own_key', { agentsOnFreeModel: 1, basesOnFreeModel: 0, ownConnection: OWN }), connections: [ownKey(true)] });
    renderPage();
    expect((await screen.findByTestId('move-assistants')).textContent).toContain(
      '1 assistant still answers on our free model, and its answers count toward the monthly limit. Moving it to a model on your key ends that limit for it.',
    );
  });

  it('with only knowledge bases on the free model, an OpenRouter key moves them', async () => {
    const calls = stubApi({ plan: () => makePlan('own_key', { agentsOnFreeModel: 0, basesOnFreeModel: 1, ownConnection: OWN }), connections: [ownKey(true)] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Move everything to my key' }));
    await screen.findByTestId('move-done');
    expect(calls.find((c) => c.url === '/api/v1/plan/move-assistants')?.body).toEqual({ connectionId: 'c-own', upstreamModel: 'deepseek/deepseek-v4-flash' });
  });

  it('on a key that is not OpenRouter, asks for an embedding model to type and test, and moves only assistants while it is empty', async () => {
    const calls = stubApi({
      plan: () => makePlan('own_key', { agentsOnFreeModel: 1, basesOnFreeModel: 1, ownConnection: { id: 'c-own', provider: 'openai', label: 'OpenAI' } }),
      connections: [ownKey(true, false)],
    });
    renderPage();
    const card = await screen.findByTestId('own-key-move');
    expect(card.textContent).toContain('Type an embedding model on your key and click Test.');
    expect(card.textContent).not.toContain('OpenRouter');
    expect(screen.queryByRole('button', { name: 'Add an OpenRouter key' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Test embedding model' }) as HTMLButtonElement).disabled).toBe(true);

    // jsdom has no scrollIntoView, which the model list calls on its highlighted option.
    Element.prototype.scrollIntoView = () => {};
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gpt-5-nano' } });
    fireEvent.click(await screen.findByRole('option', { name: 'gpt-5-nano' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move my assistants to my own model' }));
    await screen.findByTestId('move-done');
    expect(calls.find((c) => c.url === '/api/v1/plan/move-assistants')?.body).toEqual({ connectionId: 'c-own', upstreamModel: 'gpt-5-nano' });
  });

  it('on a key that is not OpenRouter, a typed embedding model that passes its test moves everything and re-indexes', async () => {
    const calls = stubApi({
      plan: () => makePlan('own_key', { agentsOnFreeModel: 0, basesOnFreeModel: 1, ownConnection: { id: 'c-own', provider: 'openai', label: 'OpenAI' } }),
      connections: [ownKey(true, false)],
      reindexing: true,
    });
    renderPage();
    const field = await screen.findByLabelText('Embedding model');
    fireEvent.change(field, { target: { value: 'text-embedding-3-small' } });
    const move = screen.getByRole('button', { name: 'Move everything to my key' }) as HTMLButtonElement;
    expect(move.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Test embedding model' }));
    expect(await screen.findByText('It works. Its vectors have 1,536 numbers.')).toBeTruthy();
    expect(calls.find((c) => c.url === '/api/v1/plan/test-embedding-model')?.body).toEqual({ connectionId: 'c-own', upstreamModel: 'text-embedding-3-small' });
    expect(move.disabled).toBe(false);
    // A passed test does not turn this into the OpenRouter case: the base is still indexed again.
    const card = screen.getByTestId('own-key-move').textContent ?? '';
    expect(card).toContain('Moving indexes it again on that model');
    expect(card).not.toContain('nothing is indexed again');

    fireEvent.click(move);
    const done = (await screen.findByTestId('move-done')).textContent ?? '';
    expect(calls.find((c) => c.url === '/api/v1/plan/move-assistants')?.body).toMatchObject({ connectionId: 'c-own', embeddingModel: 'text-embedding-3-small' });
    expect(done).toContain('1 knowledge base is re-indexing on');
    expect(done).toContain('Its pages are searchable again in a few minutes.');
  });

  it('on a key that is not OpenRouter, a failed embedding test shows the reason, keeps Move off, and a new value needs a new test', async () => {
    stubApi({
      plan: () => makePlan('own_key', { agentsOnFreeModel: 0, basesOnFreeModel: 1, ownConnection: { id: 'c-own', provider: 'openai', label: 'OpenAI' } }),
      connections: [ownKey(true, false)],
      embedTest: { ok: false, error: '404 model not found' },
    });
    renderPage();
    const field = await screen.findByLabelText('Embedding model');
    fireEvent.change(field, { target: { value: 'ghost-embed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test embedding model' }));
    expect(await screen.findByText('It did not work: 404 model not found')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Move everything to my key' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'ghost-embed-2' } });
    expect(screen.queryByText('It did not work: 404 model not found')).toBeNull();
  });

  it('tests the chat model the user picked with one message through the key, before anything moves', async () => {
    const calls = stubApi({
      plan: () => makePlan('own_key', { agentsOnFreeModel: 1, basesOnFreeModel: 0, ownConnection: { id: 'c-own', provider: 'openai', label: 'OpenAI' } }),
      connections: [ownKey(true, false)],
    });
    renderPage();
    const test = (await screen.findByRole('button', { name: 'Test chat model' })) as HTMLButtonElement;
    expect(test.disabled).toBe(true);
    Element.prototype.scrollIntoView = () => {};
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gpt-5-nano' } });
    fireEvent.click(await screen.findByRole('option', { name: 'gpt-5-nano' }));
    fireEvent.click(test);
    expect(await screen.findByText('It works. It answered in 0.8 seconds.')).toBeTruthy();
    expect(calls.find((c) => c.url === '/api/v1/plan/test-chat-model')?.body).toEqual({ connectionId: 'c-own', upstreamModel: 'gpt-5-nano' });
    expect(calls.some((c) => c.url === '/api/v1/plan/move-assistants')).toBe(false);
  });

  it('a failed chat-model test shows the reason, and a new model clears it', async () => {
    stubApi({
      plan: () => makePlan('own_key', { agentsOnFreeModel: 1, basesOnFreeModel: 0, ownConnection: { id: 'c-own', provider: 'openai', label: 'OpenAI' } }),
      connections: [ownKey(true, false)],
      chatTest: { ok: false, error: 'OpenAI request failed with status 404' },
    });
    renderPage();
    const field = await screen.findByLabelText('Model');
    fireEvent.change(field, { target: { value: 'ghost-chat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test chat model' }));
    expect(await screen.findByText('It did not work: OpenAI request failed with status 404')).toBeTruthy();
    fireEvent.change(field, { target: { value: 'ghost-chat-2' } });
    expect(screen.queryByText('It did not work: OpenAI request failed with status 404')).toBeNull();
  });

  it('uses a working OpenRouter key for the move, even when an older key of another provider lifted the plan', async () => {
    const openai = { ...ownKey(true, false), id: 'c-oa' };
    const calls = stubApi({
      plan: () => makePlan('own_key', { agentsOnFreeModel: 0, basesOnFreeModel: 1, ownConnection: { id: 'c-oa', provider: 'openai', label: 'OpenAI' } }),
      connections: [openai, ownKey(true)],
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Move everything to my key' }));
    await screen.findByTestId('move-done');
    expect(calls.find((c) => c.url === '/api/v1/plan/move-assistants')?.body).toMatchObject({ connectionId: 'c-own' });
  });

  it('shows nothing for an own-key team with nothing on the free models', async () => {
    stubApi({ plan: () => makePlan('own_key', { ownConnection: OWN, basesOnFreeModel: 0 }), connections: [ownKey(true)] });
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
