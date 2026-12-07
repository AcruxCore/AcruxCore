// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePresence } from '@/api/live-chat';
import { usePresenceHeartbeat } from './usePresenceHeartbeat';

vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ canWrite: true, me: { user: { id: 'u1' }, team: { id: 't1' } } }) }));

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

function Probe() {
  usePresenceHeartbeat();
  const presence = usePresence();
  return <p data-testid="me">{presence.data ? String(presence.data.me.available) : 'loading'}</p>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('usePresenceHeartbeat', () => {
  it('shows Away when the heartbeat answer says the server set the teammate Away', async () => {
    // After 30 idle minutes the server stores Away, but the team's Available count was already
    // lower before this heartbeat, so no presence event follows: the answer is the only signal.
    let heartbeats = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const key = `${init?.method ?? 'GET'} ${url}`;
        if (key === 'GET /api/v1/agents') return res({ data: [{ id: 'a1', liveChat: true }] });
        if (key === 'GET /api/v1/live-chat/presence') return res({ me: { available: true }, availableCount: 1 });
        if (key === 'POST /api/v1/live-chat/presence/heartbeat') {
          heartbeats++;
          return res({ available: false, availableCount: 0 });
        }
        throw new Error(`Unexpected fetch: ${key}`);
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The presence query is already loaded and says Available, as in a tab that has been open a while.
    qc.setQueryData(['live-chat', 'presence'], { me: { available: true }, availableCount: 1 });
    render(
      <QueryClientProvider client={qc}>
        <Probe />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(heartbeats).toBe(1));
    await waitFor(() => expect(screen.getByTestId('me').textContent).toBe('false'));
  });
});
