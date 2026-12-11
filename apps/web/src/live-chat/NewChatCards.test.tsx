// @vitest-environment jsdom
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatListItem } from '@/api/live-chat';
import { WidgetPreview } from '@/agents/WidgetPreview';
import { NewChatCards } from './NewChatCards';

vi.mock('@/auth/AuthContext', () => ({
  useAuth: () => ({ canWrite: true, me: { user: { id: 'u1', email: 'a@b.c', displayName: 'Ali' }, team: { id: 't1', name: 'T' }, role: 'editor' } }),
}));
const sound = vi.hoisted(() => ({ playChatSound: vi.fn() }));
vi.mock('./chat-sound', () => sound);

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

const now = Date.now();
function chat(id: string, over: Partial<ChatListItem> = {}): ChatListItem {
  return {
    handoverId: id, conversationId: `c-${id}`, agentId: 'a1', agentName: 'Help desk', status: 'open', outcome: null,
    reason: 'Wants a refund', lastVisitorMessage: 'Can I talk to someone?', requestedAt: new Date(now - 65_000).toISOString(),
    takenAt: null, assignee: null, assigneeAvailable: false, visitorOnline: true, unread: 0, ...over,
  };
}

/** A response whose body streams the given SSE text, then stays open. */
function sseResponse(text: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
    },
  });
  return { status: 200, ok: true, body } as unknown as Response;
}

interface Setup {
  waiting?: ChatListItem[];
  take?: () => Response;
  events?: () => Response | Promise<Response>;
  path?: string;
  preview?: boolean;
}

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname + loc.search}</p>;
}

function setup({ waiting = [chat('h1'), chat('h2', { agentName: 'Sales bot', reason: 'Pricing question', lastVisitorMessage: 'Is there a discount?' })], take, events, path = '/prompts', preview = false }: Setup = {}) {
  const calls: string[] = [];
  // jsdom has no CSS.escape, which the preview's cleanup uses.
  if (preview) vi.stubGlobal('CSS', { escape: (v: string) => v });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${url}`;
      calls.push(key);
      if (key === 'GET /api/v1/agents') return res({ data: [{ id: 'a1', name: 'Help desk', liveChat: true }] });
      if (key.startsWith('GET /api/v1/live-chat/chats?view=waiting')) return res({ data: waiting, nextCursor: null });
      if (key === 'GET /api/v1/live-chat/presence') return res({ me: { available: true }, availableCount: 1 });
      if (key === 'GET /api/v1/live-chat/events') return events ? events() : new Promise<Response>(() => {});
      if (key.startsWith('POST /api/v1/live-chat/chats/') && key.endsWith('/take')) return take ? take() : res({ id: 'h1' });
      throw new Error(`Unexpected fetch: ${key}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <NewChatCards />
                {preview && <WidgetPreview publicId="pub1" />}
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

beforeEach(() => sound.playChatSound.mockClear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('NewChatCards', () => {
  it('moves left of the widget preview, which sits in the same corner, while the preview is open (issue #960)', async () => {
    setup({ preview: true });
    await screen.findAllByTestId('new-chat-card');
    const stack = screen.getByLabelText('New chats');
    expect(stack.className).toContain('right-[406px]');
    expect(stack.className).not.toContain('right-4');
  });

  it('sits in the bottom-right corner when no widget preview is open', async () => {
    setup();
    await screen.findAllByTestId('new-chat-card');
    expect(screen.getByLabelText('New chats').className).toContain('right-4');
  });

  it('shows one card per waiting chat with the agent, reason, last message and wait time', async () => {
    setup();
    const cards = await screen.findAllByTestId('new-chat-card');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByText('Help desk')).toBeTruthy();
    expect(within(cards[0]!).getByText('Wants a refund')).toBeTruthy();
    expect(within(cards[0]!).getByText(/Can I talk to someone\?/)).toBeTruthy();
    expect(within(cards[0]!).getByText(/Waiting 1:0\d/)).toBeTruthy();
    expect(within(cards[1]!).getByText('Sales bot')).toBeTruthy();
  });

  it('takes the chat and opens it on the Live chat page', async () => {
    const calls = setup();
    const [first] = await screen.findAllByTestId('new-chat-card');
    fireEvent.click(within(first!).getByRole('button', { name: 'Take' }));
    await waitFor(() => expect(calls).toContain('POST /api/v1/live-chat/chats/h1/take'));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/live-chat?chat=h1'));
  });

  it('says who already took the chat when another teammate won', async () => {
    setup({
      take: () => res({ error: { code: 'HANDOVER_ALREADY_TAKEN', message: 'Sara already took this chat.', takenBy: 'Sara' } }, 409),
    });
    const [first] = await screen.findAllByTestId('new-chat-card');
    fireEvent.click(within(first!).getByRole('button', { name: 'Take' }));
    expect(await screen.findByText('Sara already took this chat.')).toBeTruthy();
    expect(within(screen.getAllByTestId('new-chat-card')[0]!).queryByRole('button', { name: 'Take' })).toBeNull();
    expect(screen.getByTestId('where').textContent).toBe('/prompts');
  });

  it('keeps Take on the card when the teammate is not Available yet', async () => {
    setup({ take: () => res({ error: { code: 'NOT_AVAILABLE', message: 'Go Available before taking a chat.' } }, 409) });
    const [first] = await screen.findAllByTestId('new-chat-card');
    fireEvent.click(within(first!).getByRole('button', { name: 'Take' }));
    expect(await within(first!).findByText('Go Available before taking a chat.')).toBeTruthy();
    expect(within(first!).getByRole('button', { name: 'Take' })).toBeTruthy();
  });

  it('hides a dismissed card only', async () => {
    setup();
    const [first] = await screen.findAllByTestId('new-chat-card');
    fireEvent.click(within(first!).getByRole('button', { name: 'Dismiss' }));
    const left = screen.getAllByTestId('new-chat-card');
    expect(left).toHaveLength(1);
    expect(within(left[0]!).getByText('Sales bot')).toBeTruthy();
  });

  it('shows the card again when a dismissed or lost chat goes back to the queue', async () => {
    // Return to queue keeps the handover id but starts a new wait.
    const waiting = [chat('h1'), chat('h2')];
    let open: (r: Response) => void = () => {};
    setup({
      waiting,
      take: () => res({ error: { code: 'HANDOVER_ALREADY_TAKEN', message: 'Sara already took this chat.', takenBy: 'Sara' } }, 409),
      events: () => new Promise<Response>((resolve) => (open = resolve)),
    });
    const [first, second] = await screen.findAllByTestId('new-chat-card');
    fireEvent.click(within(first!).getByRole('button', { name: 'Dismiss' }));
    fireEvent.click(within(second!).getByRole('button', { name: 'Take' }));
    expect(await screen.findByText('Sara already took this chat.')).toBeTruthy();
    const again = new Date().toISOString();
    waiting.splice(0, 2, chat('h1', { requestedAt: again }), chat('h2', { requestedAt: again }));
    const frame = (id: string) =>
      `event: chat.waiting\ndata: ${JSON.stringify({ handoverId: id, conversationId: `c-${id}`, agent: 'Help desk', reason: 'Wants a refund', lastVisitorMessage: 'Hi', requestedAt: again })}\n\n`;
    open(sseResponse(frame('h1') + frame('h2')));
    await waitFor(() => expect(screen.getAllByTestId('new-chat-card')).toHaveLength(2));
    for (const card of screen.getAllByTestId('new-chat-card')) expect(within(card).getByRole('button', { name: 'Take' })).toBeTruthy();
    expect(screen.queryByText('Sara already took this chat.')).toBeNull();
  });

  it('shows no cards on the Live chat page itself', async () => {
    const calls = setup({ path: '/live-chat' });
    await waitFor(() => expect(calls).toContain('GET /api/v1/agents'));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryAllByTestId('new-chat-card')).toHaveLength(0);
  });

  it('plays the sound for a new chat.waiting event, not for chats already waiting on load', async () => {
    const frame = `event: chat.waiting\ndata: ${JSON.stringify({ handoverId: 'h3', conversationId: 'c-h3', agent: 'Help desk', reason: 'Billing', lastVisitorMessage: 'Hi', requestedAt: new Date().toISOString() })}\n\n`;
    let open: (r: Response) => void = () => {};
    setup({ events: () => new Promise<Response>((resolve) => (open = resolve)) });
    await screen.findAllByTestId('new-chat-card');
    expect(sound.playChatSound).not.toHaveBeenCalled();
    open(sseResponse(frame));
    await waitFor(() => expect(sound.playChatSound).toHaveBeenCalledTimes(1));
  });
});
