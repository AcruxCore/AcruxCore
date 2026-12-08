// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { liveChatKeys } from '@/api/live-chat';
import { STREAM_QUIET_MS } from '@/lib/read-or-quiet';
import { RECONNECT_DELAYS_MS, useLiveChatEvents } from './useLiveChatEvents';

vi.mock('@/auth/AuthContext', () => ({
  useAuth: () => ({ canWrite: true, me: { user: { id: 'u1' }, team: { id: 't1', name: 'T' }, role: 'editor' } }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A stream response that sends the given frames and then stays open. */
function frames(...events: Array<[string, unknown]>): Response {
  const text = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
  const body = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode(text)) });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** Whether some invalidation since the spy started would refetch the conversation query of `cid`. */
function refreshedConversation(invalidate: { mock: { calls: unknown[][] } }, cid: string): boolean {
  const key = ['agents', 'conversation', 'a1', cid];
  return invalidate.mock.calls.some(([arg]) => {
    const filters = arg as { predicate?: (q: { queryKey: unknown[] }) => boolean } | undefined;
    return filters?.predicate?.({ queryKey: key }) === true;
  });
}

/** Whether some invalidation since the spy started would refetch the query with this key. */
function refreshedKey(invalidate: { mock: { calls: unknown[][] } }, key: readonly unknown[]): boolean {
  return invalidate.mock.calls.some(([arg]) => {
    const filters = arg as { queryKey?: readonly unknown[]; predicate?: (q: { queryKey: readonly unknown[] }) => boolean } | undefined;
    if (filters?.predicate) return filters.predicate({ queryKey: key });
    return !!filters?.queryKey && filters.queryKey.every((part, i) => part === key[i]);
  });
}

/** A stream response that opens and then sends nothing, and never ends. */
function silent(): Response {
  return new Response(new ReadableStream<Uint8Array>(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('useLiveChatEvents', () => {
  it('reopens a stream that goes quiet and refetches the chats it may have missed', async () => {
    vi.useFakeTimers();
    let opens = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        opens++;
        return silent();
      }),
    );
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    renderHook(() => useLiveChatEvents(), { wrapper });

    await vi.advanceTimersByTimeAsync(10);
    expect(opens).toBe(1);
    expect(invalidate).not.toHaveBeenCalled();

    // No byte for the quiet limit: the dead stream is dropped and opened again after the backoff.
    await vi.advanceTimersByTimeAsync(STREAM_QUIET_MS + RECONNECT_DELAYS_MS[0] + 10);
    expect(opens).toBe(2);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: liveChatKeys.all });
  });

  it('refreshes an open conversation when one of its chats starts waiting, is taken or ends', async () => {
    // A Missed thread stays open while its visitor asks again: without the refresh it never shows Take.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        frames(
          ['chat.waiting', { handoverId: 'h2', conversationId: 'c1', agent: 'Help', reason: 'x', lastVisitorMessage: null, requestedAt: 'x' }],
        ),
      ),
    );
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    renderHook(() => useLiveChatEvents(), { wrapper });
    await vi.waitFor(() => expect(refreshedConversation(invalidate, 'c1')).toBe(true));
    expect(refreshedConversation(invalidate, 'c2')).toBe(false);
    cleanup();

    // Taken or ended carry no conversation id: every open conversation refreshes.
    vi.stubGlobal('fetch', vi.fn(async () => frames(['chat.taken', { handoverId: 'h2', by: 'Sara' }])));
    const qc2 = new QueryClient();
    const invalidate2 = vi.spyOn(qc2, 'invalidateQueries');
    const wrapper2 = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc2}>{children}</QueryClientProvider>;
    renderHook(() => useLiveChatEvents(), { wrapper: wrapper2 });
    await vi.waitFor(() => expect(refreshedConversation(invalidate2, 'c9')).toBe(true));
  });

  it('refreshes the lists, not the Available count, on a chat message', async () => {
    // Every visitor and teammate line of the team reaches every tab, so it must not refetch
    // what a message cannot change.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => frames(['message', { conversationId: 'c1', id: 'm1', kind: 'visitor', content: 'hi', createdAt: 'x' }])),
    );
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    renderHook(() => useLiveChatEvents(), { wrapper });
    await vi.waitFor(() => expect(refreshedKey(invalidate, liveChatKeys.chats('mine'))).toBe(true));
    expect(refreshedConversation(invalidate, 'c1')).toBe(true);
    expect(refreshedKey(invalidate, liveChatKeys.presence)).toBe(false);
  });

  it('keeps the stream and the other listeners going when one listener throws', async () => {
    // new Notification(...) throws on Chrome for Android, inside the new-chat card's listener.
    const cancel = vi.fn();
    const fetchSpy = vi.fn(async () => {
      const text = 'event: chat.taken\ndata: {"handoverId":"h1","by":"Sara"}\n\n';
      const body = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode(text)), cancel });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const second = vi.fn();
    renderHook(
      () => {
        useLiveChatEvents(() => {
          throw new TypeError('Illegal constructor');
        });
        useLiveChatEvents(second);
      },
      { wrapper },
    );
    await vi.waitFor(() => expect(second).toHaveBeenCalledWith({ type: 'chat.taken', handoverId: 'h1', by: 'Sara' }));
    await new Promise((r) => setTimeout(r, RECONNECT_DELAYS_MS[0] + 200));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
