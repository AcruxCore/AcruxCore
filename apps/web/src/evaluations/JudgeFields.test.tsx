// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@/ui';
import { JudgeModelField } from './JudgeModelField';
import { JudgePromptField, useJudgePromptHasNoVersion } from './JudgePromptField';

/** A response object shaped exactly the way `api()` reads it — no real fetch involved. */
function fakeResponse(body: unknown, status = 200): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function wrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      MemoryRouter,
      null,
      createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, children)),
    );
  };
}

/** No retries, so a failed request settles as an error at once. */
function quietClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('JudgeModelField', () => {
  it('offers only chat models as the judge', async () => {
    const models = [
      { id: 'm1', publicName: 'gpt-4o-mini', kind: 'chat' },
      { id: 'm2', publicName: 'text-embedding-3-small', kind: 'embedding' },
      { id: 'm3', publicName: 'decider-1', kind: 'decision' },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => fakeResponse(String(url).includes('/gateway/models') ? models : [])));

    render(createElement(JudgeModelField, { id: 'judge', value: '', onChange: vi.fn(), grades: 'every result' }), {
      wrapper: wrapper(quietClient()),
    });

    await screen.findByRole('option', { name: 'gpt-4o-mini' });
    expect(screen.queryByRole('option', { name: 'text-embedding-3-small' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'decider-1' })).toBeNull();
  });

  it('does not offer the free model as a judge, since a judge call on it is always refused', async () => {
    const models = [
      { id: 'm1', publicName: 'gpt-4o-mini', kind: 'chat', managed: false },
      { id: 'm2', publicName: 'free-chat', kind: 'chat', managed: true },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => fakeResponse(String(url).includes('/gateway/models') ? models : [])));

    render(createElement(JudgeModelField, { id: 'judge', value: '', onChange: vi.fn(), grades: 'every result' }), {
      wrapper: wrapper(quietClient()),
    });

    await screen.findByRole('option', { name: 'gpt-4o-mini' });
    expect(screen.queryByRole('option', { name: 'free-chat' })).toBeNull();
  });

  it('does not claim the team has no models when the models request fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse({ error: 'boom' }, 500)));

    render(createElement(JudgeModelField, { id: 'judge', value: '', onChange: vi.fn(), grades: 'every result' }), {
      wrapper: wrapper(quietClient()),
    });

    await screen.findByTestId('judge-load-error');
    expect(screen.queryByText('No models registered yet.')).toBeNull();
    expect(screen.queryByTestId('judge-create-model')).toBeNull();
  });

  it('offers to create a model when the team has a credential but no model', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      fakeResponse(String(url).includes('/gateway/connections') ? [{ id: 'c1', provider: 'openai', label: 'OpenAI' }] : []),
    ));

    render(createElement(JudgeModelField, { id: 'judge', value: '', onChange: vi.fn(), grades: 'every result' }), {
      wrapper: wrapper(quietClient()),
    });

    await screen.findByTestId('judge-create-model');
  });

  it('says a judge needs a stored key, and links to Credentials, when the team has no credential', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse([])));

    render(createElement(JudgeModelField, { id: 'judge', value: '', onChange: vi.fn(), grades: 'every result' }), {
      wrapper: wrapper(quietClient()),
    });

    const panel = await screen.findByTestId('stored-key-required');
    expect(panel.textContent).toContain('The judge needs a model on a stored provider key');
    expect(screen.getByRole('link', { name: 'Add a credential' }).getAttribute('href')).toBe('/gateway/connections');
    expect(screen.queryByTestId('judge-create-model')).toBeNull();
  });
});

describe('JudgePromptField', () => {
  it('still selects the new prompt when committing the starter template fails', async () => {
    // Without this, the prompt is left behind unselected and each retry
    // creates "Receipts judge 2", "3", and so on.
    const created = { id: 'p-1', name: 'Receipts judge', description: null, createdAt: new Date().toISOString() };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST' && url.endsWith('/prompts')) return fakeResponse(created, 201);
        if (init?.method === 'POST' && url.includes('/versions')) return fakeResponse({ error: { message: 'nope' } }, 500);
        return fakeResponse({ data: [], total: 0, page: 1, limit: 100 });
      }),
    );
    const onChange = vi.fn();

    render(
      createElement(JudgePromptField, {
        id: 'jp',
        value: null,
        onChange,
        newPromptName: 'Receipts judge',
        grades: 'every result',
      }),
      { wrapper: wrapper(quietClient()) },
    );

    fireEvent.click(screen.getByTestId('jp-create'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ id: 'p-1', name: 'Receipts judge' }));
  });
});

describe('useJudgePromptHasNoVersion', () => {
  const picked = { id: 'p-1', name: 'empty judge' };

  it('blocks Start until the versions have loaded, so a click cannot slip through first', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));

    const { result } = renderHook(() => useJudgePromptHasNoVersion(picked), { wrapper: wrapper(quietClient()) });

    expect(result.current).toBe(true);
  });

  it('allows Start once the judge prompt has a version, and for the built-in judge', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse({ data: [{ id: 'v1', versionNumber: 1, variables: [] }], total: 1, page: 1, limit: 100 })));

    const { result } = renderHook(() => useJudgePromptHasNoVersion(picked), { wrapper: wrapper(quietClient()) });
    await waitFor(() => expect(result.current).toBe(false));

    const builtIn = renderHook(() => useJudgePromptHasNoVersion(null), { wrapper: wrapper(quietClient()) });
    expect(builtIn.result.current).toBe(false);
  });
});
