// @vitest-environment jsdom
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthValue } from '@/auth/auth-context-core';
import { useLiveChatEvents } from '@/live-chat/useLiveChatEvents';
import { usePresenceHeartbeat } from '@/live-chat/usePresenceHeartbeat';
import { liveChatKeys, useLiveChats, useTakeChat } from './live-chat';
import { keys } from './queryClient';

const encoder = new TextEncoder();
/** Like {@link sse}, but the stream stays open after the frames, so no reconnect follows. */
function openSse(...frames: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const f of frames) c.enqueue(encoder.encode(f));
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function sse(...frames: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const f of frames) c.enqueue(encoder.encode(f));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}
const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(teamId = 't1', canWrite = true, liveChat = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The team's agents, already loaded: whether any has live chat on gates the heartbeat.
  qc.setQueryData(keys.agents, [{ id: 'a1', liveChat }]);
  const auth = { me: { user: { id: 'u' }, team: { id: teamId, name: 'T' }, role: 'owner' }, canWrite } as unknown as AuthValue;
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, createElement(AuthContext.Provider, { value: auth }, children));
  return { qc, wrapper };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useLiveChatEvents', () => {
  it('reconnects after the stream ends and invalidates live-chat queries on each event', async () => {
    const { qc, wrapper } = setup();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    let opens = 0;
    vi.stubGlobal('fetch', async () => {
      opens += 1;
      return opens === 1
        ? sse(frame('presence', { availableCount: 2 }), frame('message', { conversationId: 'c9', id: 'm', kind: 'visitor', content: 'hi', createdAt: 'x' }))
        : sse(frame('chat.ended', { handoverId: 'h', outcome: 'closed' }));
    });
    const seen: string[] = [];
    const { unmount } = renderHook(() => useLiveChatEvents((e) => seen.push(e.type)), { wrapper });
    await waitFor(() => expect(seen).toEqual(['presence', 'message', 'chat.ended']), { timeout: 4000 });
    expect(opens).toBeGreaterThanOrEqual(2);
    const calls = (key: string) => spy.mock.calls.filter(([f]) => JSON.stringify((f as { queryKey?: unknown }).queryKey) === key).length;
    // The refetch on reconnect refreshes everything; the message and chat.ended events refresh
    // the chat lists; the presence event refreshes only the presence query.
    expect(calls('["live-chat"]')).toBe(1);
    expect(calls('["live-chat","chats"]')).toBe(2);
    // The message event also refreshes that conversation's detail.
    expect(spy.mock.calls.some(([f]) => typeof (f as { predicate?: unknown }).predicate === 'function')).toBe(true);
    unmount();
  });

  it('refreshes only the presence query on a presence event, and only the chat lists on a visitor event', async () => {
    const { qc, wrapper } = setup();
    qc.setQueryData(liveChatKeys.presence, { me: { available: true }, availableCount: 1 });
    qc.setQueryData(liveChatKeys.chats('waiting'), { pages: [], pageParams: [] });
    vi.stubGlobal('fetch', async () => openSse(frame('presence', { availableCount: 2 })));
    const seen: string[] = [];
    const first = renderHook(() => useLiveChatEvents((e) => seen.push(e.type)), { wrapper });
    await waitFor(() => expect(seen).toContain('presence'));
    first.unmount();
    expect(qc.getQueryState(liveChatKeys.presence)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(liveChatKeys.chats('waiting'))?.isInvalidated).toBe(false);

    qc.setQueryData(liveChatKeys.presence, { me: { available: true }, availableCount: 2 });
    vi.stubGlobal('fetch', async () => openSse(frame('visitor', { conversationId: 'c1', online: true, since: null })));
    const second = renderHook(() => useLiveChatEvents((e) => seen.push(e.type)), { wrapper });
    await waitFor(() => expect(seen).toContain('visitor'));
    second.unmount();
    expect(qc.getQueryState(liveChatKeys.presence)?.isInvalidated).toBe(false);
    expect(qc.getQueryState(liveChatKeys.chats('waiting'))?.isInvalidated).toBe(true);
  });

  it('shares one connection between subscribers and opens none for viewers', async () => {
    const open = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 }));
    vi.stubGlobal('fetch', open);
    const a = setup();
    const h1 = renderHook(() => useLiveChatEvents(), { wrapper: a.wrapper });
    const h2 = renderHook(() => useLiveChatEvents(), { wrapper: a.wrapper });
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    h1.unmount();
    h2.unmount();
    open.mockClear();
    const v = setup('t1', false);
    const h3 = renderHook(() => useLiveChatEvents(), { wrapper: v.wrapper });
    await new Promise((r) => setTimeout(r, 30));
    expect(open).not.toHaveBeenCalled();
    h3.unmount();
  });
});

describe('usePresenceHeartbeat', () => {
  it('posts lastInputAt at once and every 30 s, newest input first', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const calls: Array<{ url: string; body: { lastInputAt: string } }> = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/agents') return json({ data: [{ id: 'a1', liveChat: true }] });
      calls.push({ url, body: JSON.parse(init!.body as string) });
      return json({ available: true, availableCount: 1 });
    });
    const { wrapper } = setup();
    const { unmount } = renderHook(() => usePresenceHeartbeat(), { wrapper });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/v1/live-chat/presence/heartbeat');
    vi.setSystemTime(Date.now() + 10_000);
    window.dispatchEvent(new Event('keydown'));
    const typedAt = new Date().toISOString();
    vi.advanceTimersByTime(30_000);
    expect(calls).toHaveLength(2);
    expect(calls[1].body.lastInputAt).toBe(typedAt);
    unmount();
    vi.advanceTimersByTime(60_000);
    expect(calls).toHaveLength(2);
  });

  it('sends no heartbeat while no agent of the team has live chat on', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return url === '/api/v1/agents' ? json({ data: [{ id: 'a1', liveChat: false }] }) : json({ available: false, availableCount: 0 });
    });
    const { wrapper } = setup('t1', true, false);
    const { unmount } = renderHook(() => usePresenceHeartbeat(), { wrapper });
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.filter((u) => u.includes('/live-chat/presence'))).toEqual([]);
    unmount();
  });
});

describe('live chat hooks', () => {
  it('lists chats by view and agent, and taking one refreshes the lists', async () => {
    const { qc, wrapper } = setup();
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      urls.push(`${init?.method ?? 'GET'} ${url}`);
      return url.includes('/take') ? json({ id: 'h1' }) : json({ data: [], nextCursor: null });
    });
    const list = renderHook(() => useLiveChats('waiting', 'a1'), { wrapper });
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));
    expect(urls[0]).toBe('GET /api/v1/live-chat/chats?view=waiting&agentId=a1');
    const take = renderHook(() => useTakeChat(), { wrapper });
    await take.result.current.mutateAsync('h1');
    expect(urls).toContain('POST /api/v1/live-chat/chats/h1/take');
    await waitFor(() => expect(urls.filter((u) => u.startsWith('GET')).length).toBe(2));
    expect(qc.getQueryState(['live-chat', 'chats', 'waiting', 'a1'])?.isInvalidated).toBe(false);
  });
});
