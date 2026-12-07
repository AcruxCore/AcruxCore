// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import { AuthProvider } from '@/auth/AuthContext';
import { KnowledgeDetailPage } from './KnowledgeDetailPage';

function res(body: unknown): Response {
  return { status: 200, ok: true, text: async () => JSON.stringify(body) } as unknown as Response;
}
const doc = (over: Record<string, unknown>) => ({
  id: 'd1', knowledgeBaseId: 'kb1', filename: 'faq.md', mimeType: 'text/markdown', sizeBytes: 10, status: 'ready', error: null,
  chunkCount: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...over,
});

function renderPage(kind: string, docs: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'owner' });
      if (url === '/api/v1/knowledge-bases/kb1') {
        return res({ id: 'kb1', kind, name: 'Base', description: '', embeddingModel: 'm', dimensions: 3, chunkSize: 100, chunkOverlap: 10, documentCount: 1, chunkCount: 1 });
      }
      if (url === '/api/v1/knowledge-bases/kb1/documents') return res({ data: docs });
      if (url === '/api/v1/knowledge-bases/kb1/sitemap') return res(null);
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/knowledge/kb1']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/knowledge/:id" element={<KnowledgeDetailPage />} />
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('KnowledgeDetailPage documents', () => {
  it('shows how many documents the base holds beside the heading, by status', async () => {
    renderPage('documents', [doc({}), doc({ id: 'd2', filename: 'b.md' }), doc({ id: 'd3', filename: 'c.md', status: 'pending' })]);
    expect(await screen.findByText('3 documents: 2 ready, 1 indexing')).toBeTruthy();
  });

  it('links a document to its page on a documents base', async () => {
    renderPage('documents', [doc({})]);
    const link = await screen.findByRole('link', { name: 'faq.md' });
    expect(link.getAttribute('href')).toBe('/knowledge/kb1/documents/d1');
  });

  it('shows a tables base as tables, not document links', async () => {
    renderPage('tables', [doc({ filename: 'orders.csv', tableName: 'orders', columns: [{ name: 'id', type: 'BIGINT' }], rowCount: 3 })]);
    await screen.findByRole('button', { name: 'orders' });
    expect(screen.getByRole('heading', { name: 'Tables' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'orders.csv' })).toBeNull();
    expect(screen.queryByText('Test a search')).toBeNull();
  });

  it('says search still uses the previous version on a failed row', async () => {
    renderPage('documents', [doc({ status: 'failed', error: 'Embedding failed', searchUsesPreviousVersion: true })]);
    expect(await screen.findByText('Search still uses the previous version.')).toBeTruthy();
  });

  it('offers Retry on a document stuck in progress for over 15 minutes, not on a fresh one', async () => {
    const old = new Date(Date.now() - 16 * 60_000).toISOString();
    const fresh = new Date(Date.now() - 60_000).toISOString();
    renderPage('documents', [
      doc({ id: 'old', filename: 'old.md', status: 'pending', updatedAt: old }),
      doc({ id: 'new', filename: 'new.md', status: 'processing', updatedAt: fresh }),
    ]);
    await screen.findByText('old.md');
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  });
});
