// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import { AuthProvider } from '@/auth/AuthContext';
import { GettingStartedPage } from './GettingStartedPage';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

// GET /gateway/models lists the newest first, whatever its kind.
const MODELS = [
  { id: 'm2', publicName: 'text-embedding-3-small', kind: 'embedding', fallbacks: [] },
  { id: 'm1', publicName: 'support-model', kind: 'chat', fallbacks: [] },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('GettingStartedPage', () => {
  it('puts a chat model in the first-request snippet, even when an embedding model is newer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'owner' });
        if (url === '/api/v1/onboarding') return res({ credential: true, model: true, apiKey: true, firstRequest: false });
        if (url === '/api/v1/gateway/models') return res(MODELS);
        if (url === '/api/v1/gateway/connections') return res([]);
        if (url.startsWith('/api/v1/tools')) return res({ data: [], total: 0 });
        if (url === '/api/v1/agents') return res({ data: [] });
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/getting-started']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <ToastProvider>
            <AuthProvider>
              <Routes>
                <Route path="/getting-started" element={<GettingStartedPage />} />
              </Routes>
            </AuthProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const snippet = await screen.findByText(/chat\/completions/, { selector: 'pre, code, pre *' });
    const text = snippet.closest('pre')?.textContent ?? snippet.textContent ?? '';
    expect(text).toContain('"model": "support-model"');
    expect(text).not.toContain('text-embedding-3-small');
  });
});
