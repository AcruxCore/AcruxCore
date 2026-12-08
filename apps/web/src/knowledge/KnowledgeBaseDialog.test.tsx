// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeBase, PlanStatus } from '@/api';
import { makePlan } from '@/plan/test-plan';
import { ToastProvider } from '@/ui';
import { KnowledgeBaseDialog } from './KnowledgeBaseDialog';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

const MODELS = [
  { id: 'm-embed', publicName: 'text-embedding-3-small', kind: 'embedding' },
  { id: 'm-chat', publicName: 'gpt-4o-mini', kind: 'chat' },
  { id: 'm-dec', publicName: 'decider-1', kind: 'decision' },
];
const BASE: KnowledgeBase = {
  id: 'kb1', kind: 'documents', name: 'Docs', description: '', embeddingModelId: 'm-embed', embeddingModel: 'text-embedding-3-small',
  dimensions: 3, chunkStrategy: 'recursive', chunkSize: 500, chunkOverlap: 50, documentCount: 3, chunkCount: 9,
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
};

function setup(props: { base?: KnowledgeBase; onCreated?: (kb: KnowledgeBase) => void; models?: unknown[]; plan?: PlanStatus } = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url === '/api/v1/gateway/models') return res(props.models ?? MODELS);
      if (url === '/api/v1/plan') return res(props.plan ?? makePlan('none'));
      if (method === 'POST' && url === '/api/v1/knowledge-bases') return res({ ...BASE, ...body, id: 'kb-new' }, 201);
      if (method === 'PATCH') return res({ ...BASE, ...body, reingesting: 3 });
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <KnowledgeBaseDialog open onOpenChange={() => {}} base={props.base} onCreated={props.onCreated} />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('KnowledgeBaseDialog', () => {
  it('offers only embedding models as the embedding model', async () => {
    setup();
    await screen.findByRole('option', { name: 'text-embedding-3-small' });
    const options = Array.from((screen.getByLabelText('Embedding model') as HTMLSelectElement).options).map((o) => o.textContent);
    expect(options).toEqual(['Choose a model', 'text-embedding-3-small']);
  });

  it('labels the free embedding model with the shared page pool and what is left of it', async () => {
    const models = [{ id: 'm-free', publicName: 'free-embedding', kind: 'embedding', managed: true }, ...MODELS];
    setup({ models, plan: makePlan('own_key', { usage: { ...makePlan('free').usage, websitePages: 60 } }) });
    expect(await screen.findByRole('option', { name: 'free-embedding · Free (200 pages shared, 140 left)' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'text-embedding-3-small' })).toBeTruthy();
  });

  it('says a documents base can hold a website, not only files', async () => {
    setup();
    expect(await screen.findByText('Files, text or a website, searched by meaning')).toBeTruthy();
    expect(screen.getByText(/website pages you add are split into chunks/)).toBeTruthy();
  });

  it('says how to register an embedding model when there is none', async () => {
    setup({ models: [{ id: 'm-chat', publicName: 'gpt-4o-mini', kind: 'chat' }] });
    expect(await screen.findByText(/Register an embedding model in Gateway → Models/)).toBeTruthy();
  });

  it('creates a documents base with its chunking method, size and overlap', async () => {
    const onCreated = vi.fn();
    const calls = setup({ onCreated });
    await screen.findByRole('option', { name: 'text-embedding-3-small' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Policies' } });
    fireEvent.change(screen.getByLabelText('Embedding model'), { target: { value: 'm-embed' } });
    fireEvent.change(screen.getByLabelText('Chunking method'), { target: { value: 'markdown' } });
    fireEvent.change(screen.getByLabelText('Chunk size'), { target: { value: '800' } });
    fireEvent.change(screen.getByLabelText('Overlap'), { target: { value: '80' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
      kind: 'documents', name: 'Policies', description: '', embeddingModelId: 'm-embed', chunkStrategy: 'markdown', chunkSize: 800, chunkOverlap: 80,
    });
    expect(onCreated.mock.calls[0]![0]).toMatchObject({ id: 'kb-new' });
  });

  it('hides overlap for "By meaning" and says what it costs', async () => {
    const calls = setup({ onCreated: () => {} });
    await screen.findByRole('option', { name: 'text-embedding-3-small' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes' } });
    fireEvent.change(screen.getByLabelText('Embedding model'), { target: { value: 'm-embed' } });
    fireEvent.change(screen.getByLabelText('Chunking method'), { target: { value: 'semantic' } });

    expect(screen.queryByLabelText('Overlap')).toBeNull();
    expect(screen.getByText('By meaning costs one extra embedding call per sentence when you upload.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ chunkStrategy: 'semantic', chunkOverlap: 0 });
  });

  it('creates a tables base with only a name and description', async () => {
    const calls = setup({ onCreated: () => {} });
    fireEvent.click(screen.getByRole('radio', { name: /Tables/ }));
    expect(screen.queryByLabelText('Embedding model')).toBeNull();
    expect(screen.queryByLabelText('Chunking method')).toBeNull();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Orders' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ kind: 'tables', name: 'Orders', description: '' });
  });

  it('warns that changing the method re-embeds every document, and sends only what changed', async () => {
    const calls = setup({ base: BASE });
    await screen.findByRole('option', { name: 'text-embedding-3-small' });
    expect(screen.queryByText('Saving re-embeds all 3 documents.')).toBeNull();
    fireEvent.change(screen.getByLabelText('Chunking method'), { target: { value: 'fixed' } });
    expect(screen.getByText('Saving re-embeds all 3 documents. Chunks you edited by hand are replaced.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ name: 'Docs', description: '', chunkStrategy: 'fixed' });
  });

  it('says hand-edited chunks are replaced when a one-document base is re-chunked', async () => {
    setup({ base: { ...BASE, documentCount: 1 } });
    await screen.findByRole('option', { name: 'text-embedding-3-small' });
    fireEvent.change(screen.getByLabelText('Chunk size'), { target: { value: '900' } });
    expect(screen.getByText('Saving re-embeds its one document. Chunks you edited by hand are replaced.')).toBeTruthy();
  });

  it('renames a "By meaning" base without sending chunk settings or warning, whatever overlap it stored', async () => {
    const calls = setup({ base: { ...BASE, chunkStrategy: 'semantic', chunkOverlap: 50 } });
    await screen.findByRole('option', { name: 'text-embedding-3-small' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Docs 2' } });
    expect(screen.queryByText(/Saving re-embeds/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ name: 'Docs 2', description: '' });
  });

  it('warns about a new chunk size and sends only the size', async () => {
    const calls = setup({ base: BASE });
    await screen.findByRole('option', { name: 'text-embedding-3-small' });
    fireEvent.change(screen.getByLabelText('Chunk size'), { target: { value: '700' } });
    expect(screen.getByText('Saving re-embeds all 3 documents. Chunks you edited by hand are replaced.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ name: 'Docs', description: '', chunkSize: 700 });
  });
});
