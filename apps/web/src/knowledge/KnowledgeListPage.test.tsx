// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import { AuthProvider } from '@/auth/AuthContext';
import { KnowledgeListPage } from './KnowledgeListPage';

function res(body: unknown): Response {
  return { status: 200, ok: true, text: async () => JSON.stringify(body) } as unknown as Response;
}
const common = { description: '', chunkSize: 500, chunkOverlap: 50, chunkCount: 12, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('KnowledgeListPage', () => {
  it('shows each base’s kind, and the chunking method of a documents base', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'viewer' });
        if (url === '/api/v1/knowledge-bases') {
          return res({
            data: [
              { ...common, id: 'kb1', kind: 'documents', name: 'Policies', embeddingModel: 'text-embedding-3-small', chunkStrategy: 'semantic', documentCount: 4 },
              { ...common, id: 'kb2', kind: 'tables', name: 'Orders', embeddingModel: null, chunkStrategy: 'recursive', documentCount: 1, chunkCount: 0 },
            ],
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <ToastProvider>
            <AuthProvider>
              <KnowledgeListPage />
            </AuthProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const policies = await screen.findByRole('link', { name: /Policies/ });
    expect(within(policies).getByText('Documents')).toBeTruthy();
    expect(within(policies).getByText(/4 documents · 12 chunks · By meaning/)).toBeTruthy();
    const orders = screen.getByRole('link', { name: /Orders/ });
    expect(within(orders).getByText('Tables')).toBeTruthy();
    expect(within(orders).getByText(/^1 table · updated/)).toBeTruthy();
  });
});
