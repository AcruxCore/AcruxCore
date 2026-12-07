// @vitest-environment jsdom
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import { AuthProvider } from '@/auth/AuthContext';
import { AgentChatPage } from './AgentChatPage';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

const AGENT = {
  id: 'a1', name: 'Support bot', description: '', promptId: 'p1', promptName: 'Support', promptAlias: 'production', modelId: null, model: null,
  maxSteps: 8, tools: [], warnings: [], knowledgeBases: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
};

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname + loc.search}</p>;
}

/** Renders the chat page, with a stream for the run the test drives by hand. */
function setup(opts: { conversations?: unknown[]; c5?: unknown; path?: string } = {}) {
  // jsdom has no layout, so no scrollIntoView; the page calls it to follow the transcript.
  Element.prototype.scrollIntoView = () => undefined;
  const run: { signal?: AbortSignal; push?: (event: string, data: unknown) => void } = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'owner' });
      if (url === '/api/v1/agents/a1') return res(AGENT);
      if (url === '/api/v1/agents/a1/conversations') return res({ data: opts.conversations ?? [] });
      if (url === '/api/v1/agents/a1/conversations/c5') return res(opts.c5 ?? { id: 'c5', title: 'Old', source: 'dashboard', updatedAt: '2026-12-01T00:00:00Z', runs: [] });
      if (url.startsWith('/api/v1/agents/a1/conversations/')) return res({ id: 'c9', title: 'Hi', source: 'dashboard', updatedAt: '2026-12-01T00:00:00Z', runs: [] });
      if (method === 'POST' && url === '/api/v1/agents/a1/runs') {
        run.signal = init?.signal ?? undefined;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            const enc = new TextEncoder();
            run.push = (event, data) => controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
            // What a real fetch does when its signal aborts: the body read rejects.
            init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
          },
        });
        return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[opts.path ?? '/agents/a1/chat']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <AuthProvider>
            <Link to="/prompts">Leave</Link>
            <Link to="/agents/a1/chat?conversation=c5">Older conversation</Link>
            <Where />
            <Routes>
              <Route path="/agents/:id/chat" element={<AgentChatPage />} />
              <Route path="/prompts" element={<p>Prompts page</p>} />
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return run;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AgentChatPage', () => {
  it('stops reading the run when the user leaves the page, and never pulls them back to the chat', async () => {
    const run = setup();
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(run.push).toBeDefined());

    fireEvent.click(screen.getByRole('link', { name: 'Leave' }));
    await screen.findByText('Prompts page');
    // The run starts on the server after the user left, a new conversation with it.
    await act(async () => {
      try {
        run.push!('run.started', { runId: 'r1', traceId: 't1', conversationId: 'c9' });
      } catch {
        // The stream was already closed by the abort.
      }
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(screen.getByTestId('where').textContent).toBe('/prompts');
    expect(run.signal?.aborted).toBe(true);
  });
  it('drops the live turn when history moves to another conversation mid-run', async () => {
    const run = setup();
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Where is my order?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(run.push).toBeDefined());
    expect(screen.getByText('Where is my order?')).toBeTruthy();

    // Like the browser's Back button: the URL changes while the sidebar is disabled.
    fireEvent.click(screen.getByRole('link', { name: 'Older conversation' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/agents/a1/chat?conversation=c5'));
    await act(() => new Promise((r) => setTimeout(r, 20)));

    expect(screen.queryByText('Where is my order?')).toBeNull();
    expect(run.signal?.aborted).toBe(true);
  });

  it('labels a conversation with a live chat "Website · Team" and shows its live rows between the runs', async () => {
    const run = (id: string, message: string, output: string, startedAt: string) => ({
      id, agentId: 'a1', conversationId: 'c5', status: 'succeeded', source: 'website', input: { message, variables: {} }, output,
      stepCount: 1, traceId: null, promptVersionId: null, model: null, totalTokens: null, costUsd: null, error: null, startedAt, endedAt: startedAt, steps: [],
    });
    setup({
      path: '/agents/a1/chat?conversation=c5',
      conversations: [
        { id: 'c5', agentId: 'a1', title: 'Refund', source: 'website', createdAt: '2026-12-07T10:00:00Z', updatedAt: '2026-12-07T10:10:00Z', hasLiveChat: true },
        { id: 'c6', agentId: 'a1', title: 'Hours', source: 'website', createdAt: '2026-12-07T09:00:00Z', updatedAt: '2026-12-07T09:10:00Z', hasLiveChat: false },
      ],
      c5: {
        id: 'c5', agentId: 'a1', title: 'Refund', source: 'website', updatedAt: '2026-12-07T10:10:00Z', hasLiveChat: true, mode: 'agent', assignee: null,
        runs: [run('r1', 'I want a refund', 'Getting someone.', '2026-12-07T10:00:00Z'), run('r2', 'Thanks!', 'Glad to help.', '2026-12-07T10:08:00Z')],
        liveMessages: [
          { id: 'l1', kind: 'event', event: 'member_joined', content: 'Sara joined the chat', name: null, createdAt: '2026-12-07T10:01:00Z' },
          { id: 'l2', kind: 'member', event: null, content: 'Refund sent.', name: 'Sara Ahmed', createdAt: '2026-12-07T10:02:00Z' },
          { id: 'l3', kind: 'event', event: 'ended', content: 'The chat with the team has ended.', name: null, createdAt: '2026-12-07T10:05:00Z' },
        ],
      },
    });
    const list = await screen.findByTestId('conversation-list');
    await waitFor(() => expect(list.textContent).toContain('Website · Team'));
    expect(list.textContent?.match(/Website · Team/g)).toHaveLength(1);
    const transcript = screen.getByTestId('chat-transcript');
    await waitFor(() => expect(transcript.textContent).toContain('Refund sent.'));
    const text = transcript.textContent ?? '';
    const order = ['I want a refund', 'Sara joined the chat', 'Refund sent.', 'The chat with the team has ended.', 'Thanks!'].map((t) => text.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(transcript.textContent).toContain('Sara Ahmed');
  });

  it.each([
    ['isComposing', { isComposing: true }],
    ['Safari keyCode 229', { keyCode: 229 }],
  ])('does not start a run on the Enter that confirms an IME composition (%s)', async (_name, extra) => {
    const run = setup();
    const box = await screen.findByLabelText('Message');
    fireEvent.change(box, { target: { value: '你好' } });
    fireEvent.keyDown(box, { key: 'Enter', ...extra });
    await new Promise((r) => setTimeout(r, 20));
    expect(run.signal).toBeUndefined();
    expect((box as HTMLTextAreaElement).value).toBe('你好');
  });
});
