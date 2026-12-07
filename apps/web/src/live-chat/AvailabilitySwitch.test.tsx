// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { liveChatKeys } from '@/api/live-chat';
import { AvailabilitySwitch } from './AvailabilitySwitch';

const role = vi.hoisted(() => ({ canWrite: true, me: { user: { id: 'u1' }, team: { id: 't1' } } }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => role }));

const AWAY_NOTICE = 'You were set to Away after 30 minutes without activity.';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

function setup(opts: { liveChat?: boolean; available?: () => boolean; waiting?: number; failSwitch?: boolean } = {}) {
  const posts: unknown[] = [];
  let available = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${url}`;
      if (key === 'GET /api/v1/agents') return res({ data: [{ id: 'a1', liveChat: opts.liveChat ?? true }] });
      if (key === 'GET /api/v1/live-chat/presence') return res({ me: { available: opts.available ? opts.available() : available }, availableCount: 1 });
      if (key.startsWith('GET /api/v1/live-chat/chats?view=waiting')) {
        return res({ data: Array.from({ length: opts.waiting ?? 0 }, (_, i) => ({ handoverId: `h${i}` })), nextCursor: null });
      }
      if (key === 'POST /api/v1/live-chat/presence') {
        const body = JSON.parse(String(init?.body)) as { available: boolean };
        posts.push(body);
        if (opts.failSwitch) return res({ error: { code: 'INTERNAL', message: 'boom' } }, 500);
        available = body.available;
        return res({ available, availableCount: 1 });
      }
      if (key === 'GET /api/v1/live-chat/events') return new Promise<Response>(() => {});
      throw new Error(`Unexpected fetch: ${key}`);
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AvailabilitySwitch />
    </QueryClientProvider>,
  );
  return { posts, qc };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AvailabilitySwitch', () => {
  it('is hidden when no agent has live chat on', async () => {
    setup({ liveChat: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('shows Away and the waiting count, and asks for notification permission the first time it goes Available', async () => {
    const requestPermission = vi.fn(async () => 'granted');
    vi.stubGlobal('Notification', Object.assign(function Notification() {}, { permission: 'default', requestPermission }));
    const { posts } = setup({ waiting: 3 });
    const sw = await screen.findByRole('switch', { name: /Away/ });
    expect(await screen.findByLabelText('3 chats waiting')).toBeTruthy();
    fireEvent.click(sw);
    await waitFor(() => expect(posts).toEqual([{ available: true }]));
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('switch', { name: /Available/ })).toBeTruthy();
  });

  it('says why when the server set the switch to Away, and not when the user turned it off', async () => {
    let serverAvailable = true;
    const { qc } = setup({ available: () => serverAvailable });
    await screen.findByRole('switch', { name: /Available/ });
    serverAvailable = false;
    await act(() => qc.invalidateQueries({ queryKey: liveChatKeys.presence }));
    expect(await screen.findByText(AWAY_NOTICE)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(AWAY_NOTICE)).toBeNull();
  });

  it('shows no notice when the user switches to Away', async () => {
    let serverAvailable = true;
    const { posts } = setup({ available: () => serverAvailable });
    await screen.findByRole('switch', { name: /Available/ });
    serverAvailable = false;
    fireEvent.click(await screen.findByRole('switch', { name: /Available/ }));
    await screen.findByRole('switch', { name: /Away/ });
    expect(posts).toEqual([{ available: false }]);
    expect(screen.queryByText(AWAY_NOTICE)).toBeNull();
  });

  it('still says why after a failed switch-off, when the server later sets Away', async () => {
    let serverAvailable = true;
    const { posts, qc } = setup({ available: () => serverAvailable, failSwitch: true });
    fireEvent.click(await screen.findByRole('switch', { name: /Available/ }));
    await waitFor(() => expect(posts).toEqual([{ available: false }]));
    await waitFor(() => expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByRole('switch', { name: /Available/ })).toBeTruthy();
    serverAvailable = false;
    await act(() => qc.invalidateQueries({ queryKey: liveChatKeys.presence }));
    expect(await screen.findByText(AWAY_NOTICE)).toBeTruthy();
  });
});
