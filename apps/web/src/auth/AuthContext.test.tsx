// @vitest-environment jsdom
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './AuthContext';

// Better Auth's client holds its own fetch, so its sign-out is replaced with one that records
// its turn in the same request log as everything else.
const signOutCalls: Array<() => void> = [];
vi.mock('./authClient', () => ({
  authClient: {
    signOut: async () => {
      for (const note of signOutCalls) note();
      return { data: { success: true }, error: null };
    },
  },
}));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Call = { method: string; url: string; body: unknown };

/** Signed in with `role`; records every request in order. `presence` answers the presence-off request. */
function setup(role: 'owner' | 'editor' | 'viewer', presence: () => Promise<Response> = async () => json({ available: false, availableCount: 0 })) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const raw = init?.body ?? null;
    calls.push({ method, url, body: typeof raw === 'string' ? JSON.parse(raw) : raw });
    if (url.endsWith('/api/v1/auth/me')) return json({ user: { id: 'u1', email: 'e@x.com' }, team: { id: 't1', name: 'T' }, role });
    if (url.endsWith('/api/v1/live-chat/presence')) return presence();
    return json({ success: true });
  });
  signOutCalls.length = 0;
  signOutCalls.push(() => calls.push({ method: 'POST', url: '/api/v1/auth/sign-out', body: null }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, createElement(AuthProvider, null, children));
  return { calls, wrapper };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('signOut', () => {
  it('switches live chat presence off before ending the session', async () => {
    const { calls, wrapper } = setup('editor');
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
    await act(() => result.current.signOut());

    const presence = calls.findIndex((c) => c.method === 'POST' && c.url.endsWith('/api/v1/live-chat/presence'));
    const signOut = calls.findIndex((c) => c.url.includes('/api/v1/auth/sign-out'));
    expect(presence).toBeGreaterThanOrEqual(0);
    expect(calls[presence]!.body).toEqual({ available: false });
    expect(signOut).toBeGreaterThan(presence);
    await waitFor(() => expect(result.current.isAuthenticated).toBe(false));
  });

  it('still signs out when the presence request fails, and sends none for a viewer', async () => {
    const failing = setup('owner', async () => {
      throw new TypeError('network down');
    });
    const owner = renderHook(() => useAuth(), { wrapper: failing.wrapper });
    await waitFor(() => expect(owner.result.current.isAuthenticated).toBe(true));
    await act(() => owner.result.current.signOut());
    expect(failing.calls.some((c) => c.url.includes('/api/v1/auth/sign-out'))).toBe(true);
    await waitFor(() => expect(owner.result.current.isAuthenticated).toBe(false));
    owner.unmount();
    vi.unstubAllGlobals();

    const viewer = setup('viewer');
    const v = renderHook(() => useAuth(), { wrapper: viewer.wrapper });
    await waitFor(() => expect(v.result.current.isAuthenticated).toBe(true));
    await act(() => v.result.current.signOut());
    expect(viewer.calls.some((c) => c.url.endsWith('/api/v1/live-chat/presence'))).toBe(false);
    expect(viewer.calls.some((c) => c.url.includes('/api/v1/auth/sign-out'))).toBe(true);
  });
});
