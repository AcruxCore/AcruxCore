// @vitest-environment jsdom
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, setUnauthorizedHandler } from './client';
import { streamAgentRun } from './agents';
import { useUploadDocuments } from './knowledge';

function res(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthorizedHandler(null);
});

describe('requests that bypass api()', () => {
  it('streamAgentRun signs the user out on a 401 like every other dashboard call', async () => {
    const signOut = vi.fn();
    setUnauthorizedHandler(signOut);
    vi.stubGlobal('fetch', async () => res({ error: { code: 'UNAUTHORIZED', message: 'Sign in again.' } }, 401));
    await expect(streamAgentRun('a1', { message: 'hi', newConversation: true }, () => undefined)).rejects.toBeInstanceOf(ApiError);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('streamAgentRun keeps the error envelope’s extra fields, such as the missing variables', async () => {
    vi.stubGlobal('fetch', async () => res({ error: { code: 'MISSING_VARIABLES', message: 'Missing: tone', missing: ['tone'] } }, 400));
    const err = (await streamAgentRun('a1', { message: 'hi', newConversation: true }, () => undefined).catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe('MISSING_VARIABLES');
    expect(err.extra).toEqual({ missing: ['tone'] });
  });

  it('a document upload signs the user out on a 401', async () => {
    const signOut = vi.fn();
    setUnauthorizedHandler(signOut);
    vi.stubGlobal('fetch', async () => res({ error: { code: 'UNAUTHORIZED', message: 'Sign in again.' } }, 401));
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: new QueryClient() }, children);
    const { result } = renderHook(() => useUploadDocuments('kb1'), { wrapper });
    await act(() => result.current.mutateAsync([new File(['x'], 'a.md')]));
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
