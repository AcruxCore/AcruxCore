// @vitest-environment jsdom
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMoveAssistants } from './plan';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useMoveAssistants', () => {
  it('marks knowledge bases stale, so a moved base stops showing the free limits', async () => {
    const body = { model: null, movedAgentIds: [], embeddingModel: { id: 'm', publicName: 'e', upstreamModel: 'e' }, movedKnowledgeBaseIds: ['kb1'] };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
    const qc = new QueryClient();
    qc.setQueryData(['knowledge', 'base', 'kb1'], { id: 'kb1', onFreeModel: true });
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useMoveAssistants(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ connectionId: 'c1', upstreamModel: 'x' });
    });
    expect(qc.getQueryState(['knowledge', 'base', 'kb1'])?.isInvalidated).toBe(true);
  });
});
