// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/auth/AuthContext';
import { Sidebar } from './Sidebar';

function res(body: unknown): Response {
  return { status: 200, ok: true, text: async () => JSON.stringify(body) } as unknown as Response;
}

const MANAGED = { id: 'c-free', provider: 'openai_compatible', label: 'Free models', keyLastFour: 'free', config: {}, managed: true, verifiedAt: null };
const OWN_UNTESTED = { id: 'c-own', provider: 'openai', label: 'Mine', keyLastFour: 'AB12', config: {}, managed: false, verifiedAt: null };
const OWN_VERIFIED = { ...OWN_UNTESTED, verifiedAt: '2026-12-04T10:00:00.000Z' };

/** `pending` never answers the connections request; `error` answers it with a 500. */
async function renderSidebar(connections: unknown[] | 'pending' | 'error', liveChat: { enabled: boolean; waiting: number } = { enabled: false, waiting: 0 }) {
  const fetched = vi.fn(async (url: string) => {
    if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'owner' });
    if (url === '/api/v1/gateway/connections') {
      if (connections === 'pending') return new Promise<Response>(() => {});
      if (connections === 'error') return { status: 500, ok: false, text: async () => JSON.stringify({ error: { code: 'INTERNAL', message: 'boom' } }) } as unknown as Response;
      return res(connections);
    }
    if (url === '/api/v1/agents') return res({ data: [{ id: 'a1', name: 'Help desk', liveChat: liveChat.enabled }] });
    if (url === '/api/v1/live-chat/chats?view=waiting') {
      return res({ data: Array.from({ length: liveChat.waiting }, (_, i) => ({ handoverId: `h${i}` })), nextCursor: null });
    }
    // The live chat stream stays open for as long as the sidebar is shown.
    if (url === '/api/v1/live-chat/events') return new Promise<Response>(() => {});
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetched);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthProvider>
          <Sidebar />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(fetched).toHaveBeenCalledWith('/api/v1/gateway/connections', expect.anything()));
  // Let the connections query settle before reading the locks.
  await screen.findByText('Playground');
  await new Promise((r) => setTimeout(r, 0));
}

const playgroundLocked = () => screen.getByText('Playground').closest('a')?.getAttribute('data-locked') === 'true';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Sidebar locks', () => {
  it('locks for a team with only the free models', async () => {
    await renderSidebar([MANAGED]);
    await waitFor(() => expect(playgroundLocked()).toBe(true));
    expect(screen.getByTestId('sidebar-lock-legend')).toBeTruthy();
  });

  it('unlocks for a key of the team\'s own that has not passed its test, as keys saved before the test do', async () => {
    await renderSidebar([MANAGED, OWN_UNTESTED]);
    await new Promise((r) => setTimeout(r, 20));
    expect(playgroundLocked()).toBe(false);
    expect(screen.queryByTestId('sidebar-lock-legend')).toBeNull();
  });

  it('unlocks for a verified key of the team\'s own', async () => {
    await renderSidebar([MANAGED, OWN_VERIFIED]);
    await waitFor(() => expect(screen.getByText('Playground').closest('a')).toBeTruthy());
    await new Promise((r) => setTimeout(r, 20));
    expect(playgroundLocked()).toBe(false);
    expect(screen.queryByTestId('sidebar-lock-legend')).toBeNull();
  });

  it('keeps the locks while the connections load', async () => {
    await renderSidebar('pending');
    expect(playgroundLocked()).toBe(true);
    expect(screen.getByTestId('sidebar-lock-legend')).toBeTruthy();
  });

  it('keeps the locks when the connections cannot be read', async () => {
    await renderSidebar('error');
    await new Promise((r) => setTimeout(r, 20));
    expect(playgroundLocked()).toBe(true);
    expect(screen.getByTestId('sidebar-lock-legend')).toBeTruthy();
  });
});

describe('Sidebar live chat', () => {
  it('links to the Live chat page with the number of waiting chats', async () => {
    await renderSidebar([OWN_VERIFIED], { enabled: true, waiting: 3 });
    const link = screen.getByText('Live chat').closest('a');
    expect(link?.getAttribute('href')).toBe('/live-chat');
    await waitFor(() => expect(screen.getByLabelText('3 chats waiting')).toBeTruthy());
  });

  it('shows no count when no agent has live chat on', async () => {
    await renderSidebar([OWN_VERIFIED], { enabled: false, waiting: 0 });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText('Live chat')).toBeTruthy();
    expect(screen.queryByLabelText(/chats waiting/)).toBeNull();
  });
});
