// @vitest-environment jsdom
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  hasDocumentsInFlight,
  uploadOneByOne,
  useDeleteChunk,
  useDocument,
  useDocumentChunks,
  useUpdateChunk,
  useUpdateDocument,
  useKnowledgeBases,
} from './knowledge';
import type { KnowledgeDocument } from './knowledge';

const doc = (status: KnowledgeDocument['status']) => ({ status }) as KnowledgeDocument;

describe('hasDocumentsInFlight', () => {
  it('keeps polling only while a document is pending or processing', () => {
    expect(hasDocumentsInFlight(undefined)).toBe(false);
    expect(hasDocumentsInFlight([doc('ready'), doc('failed')])).toBe(false);
    expect(hasDocumentsInFlight([doc('ready'), doc('pending')])).toBe(true);
    expect(hasDocumentsInFlight([doc('processing')])).toBe(true);
  });
});

describe('uploadOneByOne', () => {
  it('sends one request per file, so no request outgrows the proxy body limit, and keeps going past a failure', async () => {
    const files = ['a.md', 'b.pdf', 'c.txt'].map((n) => new File(['x'], n));
    const sent: string[][] = [];
    const result = await uploadOneByOne(files, async (batch) => {
      sent.push(batch.map((f) => f.name));
      if (batch[0]!.name === 'b.pdf') throw new Error('No text could be extracted.');
      return [{ filename: batch[0]!.name } as KnowledgeDocument];
    });

    expect(sent).toEqual([['a.md'], ['b.pdf'], ['c.txt']]);
    expect(result.added.map((d) => d.filename)).toEqual(['a.md', 'c.txt']);
    expect(result.failed).toEqual([{ name: 'b.pdf', message: 'No text could be extracted.' }]);
  });
});

describe('document and chunk hooks', () => {
  function wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }, children);
  }
  function stubFetch() {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const status = init?.method === 'DELETE' ? 204 : 200;
        return { status, ok: true, text: async () => (status === 204 ? '' : JSON.stringify({ data: [], text: 'hi', id: 'd1', status: 'ready' })) } as unknown as Response;
      }),
    );
    return calls;
  }
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('calls the document and chunk routes with the right methods', async () => {
    const calls = stubFetch();
    const base = '/api/v1/knowledge-bases/kb1/documents/d1';
    const docQuery = renderHook(() => useDocument('kb1', 'd1'), { wrapper });
    await waitFor(() => expect(docQuery.result.current.isSuccess).toBe(true));
    const chunks = renderHook(() => useDocumentChunks('kb1', 'd1'), { wrapper });
    await waitFor(() => expect(chunks.result.current.isSuccess).toBe(true));
    const upd = renderHook(() => useUpdateDocument('kb1', 'd1'), { wrapper });
    await act(() => upd.result.current.mutateAsync({ text: 'new' }));
    const updChunk = renderHook(() => useUpdateChunk('kb1', 'd1'), { wrapper });
    await act(() => updChunk.result.current.mutateAsync({ chunkId: 'c1', content: 'x' }));
    const delChunk = renderHook(() => useDeleteChunk('kb1', 'd1'), { wrapper });
    await act(() => delChunk.result.current.mutateAsync('c1'));

    expect(calls).toEqual([
      { url: base, method: 'GET', body: undefined },
      { url: `${base}/chunks`, method: 'GET', body: undefined },
      { url: base, method: 'PATCH', body: { text: 'new' } },
      { url: `${base}/chunks/c1`, method: 'PATCH', body: { content: 'x' } },
      { url: `${base}/chunks/c1`, method: 'DELETE', body: undefined },
    ]);
  });
});

describe('useKnowledgeBases', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    focusManager.setFocused(undefined);
  });

  it('refetches when the window regains focus, even inside the app-wide 15 s stale time', async () => {
    let gets = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        gets++;
        return { status: 200, ok: true, text: async () => JSON.stringify({ data: [{ id: 'kb1', documentCount: gets }] }) } as unknown as Response;
      }),
    );
    // The app's own defaults (queryClient.ts): focus refetch off, 15 s stale time.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000, refetchOnWindowFocus: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(() => useKnowledgeBases(), { wrapper });
    await waitFor(() => expect(result.current.data?.[0]?.documentCount).toBe(1));

    // Uploading in another tab, then coming back: the card count must not stay stale.
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(result.current.data?.[0]?.documentCount).toBeGreaterThan(1));
  });
});
