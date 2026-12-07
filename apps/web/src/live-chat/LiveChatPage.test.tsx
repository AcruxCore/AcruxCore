// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatListItem } from '@/api/live-chat';
import { ToastProvider } from '@/ui';
import { LiveChatPage } from './LiveChatPage';

const role = vi.hoisted(() => ({
  canWrite: true,
  me: { user: { id: 'u1', email: 'ali@b.c', displayName: 'Ali Khan' }, team: { id: 't1', name: 'T' }, role: 'editor' },
}));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => role }));

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

const T0 = Date.parse('2026-12-07T10:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

function chat(id: string, over: Partial<ChatListItem> = {}): ChatListItem {
  return {
    handoverId: id, conversationId: `c-${id}`, agentId: 'a1', agentName: 'Help desk', status: 'open', outcome: null,
    reason: 'Wants a refund', lastVisitorMessage: 'Anyone there?', requestedAt: at(0), takenAt: null, assignee: null,
    assigneeAvailable: false, visitorOnline: true, unread: 0, ...over,
  };
}

const MINE = chat('m1', { status: 'taken', takenAt: at(10), assignee: { id: 'u1', name: 'Ali Khan' }, assigneeAvailable: true, unread: 2, lastVisitorMessage: 'Still there?' });
const OTHERS = chat('o1', { status: 'taken', takenAt: at(10), assignee: { id: 'u2', name: 'Sara Ahmed' }, assigneeAvailable: false, visitorOnline: false });
const WAITING = chat('w1');

// Two Missed chats: one whose visitor has since asked again (a new handover w9 waits in the same
// conversation), and one with nothing open.
const MISSED_AGAIN = chat('x1', { status: 'ended', outcome: 'timed_out', visitorOnline: false });
const MISSED_DONE = chat('x2', { status: 'ended', outcome: 'timed_out', visitorOnline: false });

/** `activeHandoverId` defaults to the chat id in the conversation id, except in `agent` mode. */
function conversation(cid: string, mode: string, assignee: { id: string; name: string } | null, activeHandoverId = mode === 'agent' ? null : cid.slice(2)) {
  return {
    id: cid, agentId: 'a1', title: 'Refund', source: 'website', createdAt: at(0), updatedAt: at(30), hasLiveChat: true, mode, assignee, activeHandoverId,
    runs: [
      {
        id: 'r1', agentId: 'a1', conversationId: cid, status: 'succeeded', source: 'website', input: { message: 'I want a refund', variables: {} },
        output: 'Let me get someone from the team.', stepCount: 1, traceId: 'tr1', promptVersionId: null, model: null, totalTokens: null,
        costUsd: null, error: null, startedAt: at(0), endedAt: at(2), steps: [],
      },
    ],
    liveMessages: [
      { id: 'l1', kind: 'event', event: 'member_joined', content: 'Ali joined the chat', name: null, createdAt: at(10) },
      { id: 'l2', kind: 'member', event: null, content: 'Hi, I can help.', name: 'Ali Khan', createdAt: at(12) },
      { id: 'l3', kind: 'visitor', event: null, content: 'Still there?', name: null, createdAt: at(20) },
    ],
  };
}

function setup(path = '/live-chat') {
  const calls: Array<{ key: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${url}`;
      calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (key === 'GET /api/v1/agents') return res({ data: [{ id: 'a1', name: 'Help desk', liveChat: true }, { id: 'a2', name: 'Sales bot', liveChat: true }] });
      if (key.startsWith('GET /api/v1/live-chat/chats?view=waiting')) return res({ data: [WAITING], nextCursor: null });
      if (key.startsWith('GET /api/v1/live-chat/chats?view=mine')) return res({ data: [MINE], nextCursor: null });
      if (key.startsWith('GET /api/v1/live-chat/chats?view=others')) return res({ data: [OTHERS], nextCursor: null });
      if (key.startsWith('GET /api/v1/live-chat/chats?view=missed')) return res({ data: [MISSED_AGAIN, MISSED_DONE], nextCursor: null });
      if (key === 'GET /api/v1/agents/a1/conversations/c-x1') return res(conversation('c-x1', 'waiting', null, 'w9'));
      if (key === 'GET /api/v1/agents/a1/conversations/c-x2') return res(conversation('c-x2', 'agent', null));
      if (key === 'GET /api/v1/agents/a1/conversations/c-m1') return res(conversation('c-m1', 'human', { id: 'u1', name: 'Ali Khan' }));
      if (key === 'GET /api/v1/agents/a1/conversations/c-o1') return res(conversation('c-o1', 'human', { id: 'u2', name: 'Sara Ahmed' }));
      if (key === 'GET /api/v1/agents/a1/conversations/c-w1') return res(conversation('c-w1', 'waiting', null));
      if (key === 'POST /api/v1/live-chat/chats/m1/messages') return res({ id: 'l9', conversationId: 'c-m1', kind: 'member', content: 'x', createdAt: at(40) }, 201);
      if (key.startsWith('POST /api/v1/live-chat/chats/')) return res({ id: 'x' });
      if (key === 'GET /api/v1/live-chat/events') return new Promise<Response>(() => {});
      throw new Error(`Unexpected fetch: ${key}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <Routes>
            <Route path="/live-chat" element={<LiveChatPage />} />
          </Routes>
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

describe('LiveChatPage', () => {
  it('shows the unread count on the Mine tab and on the chat in it', async () => {
    setup();
    expect(await screen.findByRole('tab', { name: 'Mine (2)' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Waiting (1)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Mine (2)' }));
    const list = await screen.findByTestId('chat-list');
    expect(await within(list).findByLabelText('2 unread')).toBeTruthy();
    expect(within(list).getByText('Still there?')).toBeTruthy();
  });

  it('shows the whole thread of your chat and sends with Enter', async () => {
    const calls = setup('/live-chat?view=mine&chat=m1');
    const thread = await screen.findByTestId('chat-thread');
    expect(await within(thread).findByText('I want a refund')).toBeTruthy();
    expect(within(thread).getByText('Let me get someone from the team.')).toBeTruthy();
    expect(within(thread).getByText(/Ali joined the chat/)).toBeTruthy();
    expect(within(thread).getByText('Hi, I can help.')).toBeTruthy();
    expect(within(thread).getByText('Visitor online')).toBeTruthy();
    expect(within(thread).getByRole('link', { name: 'Open conversation' }).getAttribute('href')).toBe('/agents/a1/chat?conversation=c-m1');
    expect(within(thread).getByRole('button', { name: 'Close chat' })).toBeTruthy();
    expect(within(thread).getByRole('button', { name: 'Return to queue' })).toBeTruthy();

    const box = within(thread).getByLabelText('Message to the visitor');
    fireEvent.change(box, { target: { value: 'Refund is on its way.' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls.find((c) => c.key === 'POST /api/v1/live-chat/chats/m1/messages')?.body).toEqual({ content: 'Refund is on its way.' }));
  });

  it.each([
    ['isComposing', { isComposing: true }],
    ['Safari keyCode 229', { keyCode: 229 }],
  ])('does not send on the Enter that confirms an IME composition (%s)', async (_name, extra) => {
    const calls = setup('/live-chat?view=mine&chat=m1');
    const thread = await screen.findByTestId('chat-thread');
    const box = await within(thread).findByLabelText('Message to the visitor');
    fireEvent.change(box, { target: { value: 'こんにちは' } });
    fireEvent.keyDown(box, { key: 'Enter', ...extra });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.map((c) => c.key)).not.toContain('POST /api/v1/live-chat/chats/m1/messages');
    expect((box as HTMLTextAreaElement).value).toBe('こんにちは');
  });

  it('offers Take over, and no message box, for a chat whose assignee is away', async () => {
    const calls = setup('/live-chat?view=others&chat=o1');
    const thread = await screen.findByTestId('chat-thread');
    await within(thread).findByText('I want a refund');
    expect(within(thread).getByText('Visitor left')).toBeTruthy();
    expect(within(thread).queryByLabelText('Message to the visitor')).toBeNull();
    expect(within(thread).queryByRole('button', { name: 'Close chat' })).toBeNull();
    fireEvent.click(within(thread).getByRole('button', { name: 'Take over' }));
    await waitFor(() => expect(calls.map((c) => c.key)).toContain('POST /api/v1/live-chat/chats/o1/take'));
  });

  it('offers Take for a waiting chat', async () => {
    const calls = setup('/live-chat?chat=w1');
    const thread = await screen.findByTestId('chat-thread');
    fireEvent.click(await within(thread).findByRole('button', { name: 'Take' }));
    await waitFor(() => expect(calls.map((c) => c.key)).toContain('POST /api/v1/live-chat/chats/w1/take'));
  });

  it("acts on the conversation's open handover, not on the Missed entry picked", async () => {
    const calls = setup('/live-chat?view=missed&chat=x1');
    const thread = await screen.findByTestId('chat-thread');
    fireEvent.click(await within(thread).findByRole('button', { name: 'Take' }));
    await waitFor(() => expect(calls.map((c) => c.key)).toContain('POST /api/v1/live-chat/chats/w9/take'));
    expect(calls.map((c) => c.key)).not.toContain('POST /api/v1/live-chat/chats/x1/take');
  });

  it('offers nothing for a Missed chat whose conversation has no open handover', async () => {
    setup('/live-chat?view=missed&chat=x2');
    const thread = await screen.findByTestId('chat-thread');
    await within(thread).findByText('I want a refund');
    expect(within(thread).getByText('Nobody took the chat before the wait limit.')).toBeTruthy();
    expect(within(thread).queryAllByRole('button')).toEqual([]);
    expect(within(thread).queryByLabelText('Message to the visitor')).toBeNull();
  });

  it('filters the lists by agent', async () => {
    const calls = setup();
    await screen.findByRole('tab', { name: 'Mine (2)' });
    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'a2' } });
    await waitFor(() => expect(calls.map((c) => c.key)).toContain('GET /api/v1/live-chat/chats?view=waiting&agentId=a2'));
  });
});
