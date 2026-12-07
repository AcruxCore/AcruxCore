// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import { AuthProvider } from '@/auth/AuthContext';
import { AgentEditorPage } from './AgentEditorPage';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => (body === undefined ? '' : JSON.stringify(body)) } as unknown as Response;
}

const kbBase = {
  description: '', dimensions: 3, chunkSize: 500, chunkOverlap: 50, documentCount: 2, chunkCount: 6,
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
};
const DOCS_KB = {
  ...kbBase, id: 'kb1', kind: 'documents', name: 'Product docs', embeddingModelId: 'm-embed', embeddingModel: 'text-embedding-3-small',
  chunkStrategy: 'markdown',
};
const TABLES_KB = {
  ...kbBase, id: 'kb2', kind: 'tables', name: 'Orders', embeddingModelId: null, embeddingModel: null, dimensions: null,
  chunkStrategy: 'recursive',
};
const MODELS = [
  { id: 'm-chat', publicName: 'gpt-4o-mini', kind: 'chat' },
  { id: 'm-dec', publicName: 'decider-1', kind: 'decision' },
  { id: 'm-embed', publicName: 'text-embedding-3-small', kind: 'embedding' },
  { id: 'm-rerank', publicName: 'jina-v3', kind: 'rerank' },
];
const AGENT = {
  id: 'a1', name: 'Support bot', description: '', promptId: 'p1', promptName: 'Support', promptAlias: 'production', modelId: null, model: null,
  maxSteps: 8, tools: [], warnings: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
  knowledgeBases: [
    {
      id: 'kb1', name: 'Product docs', toolName: 'search_product_docs', topK: 5, rerankModelId: null, rerankModel: null,
      deciderModelId: null, deciderModel: null, deciderThreshold: 0.5,
    },
  ],
};

type Override = (body: unknown) => Response;

function setup(opts: { bases?: unknown[]; basesFail?: boolean; agent?: unknown; models?: unknown[]; overrides?: Record<string, Override> } = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      const key = `${method} ${url}`;
      if (opts.overrides?.[key]) return opts.overrides[key]!(body);
      if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'owner' });
      if (key === 'GET /api/v1/agents/a1') return res(opts.agent ?? AGENT);
      if (url.startsWith('/api/v1/prompts?')) return res({ data: [{ id: 'p1', name: 'Support' }], total: 1, page: 1, limit: 100 });
      if (url === '/api/v1/prompts/p1/aliases') return res([{ id: 'al1', alias: 'production', versionNumber: 1 }]);
      if (url === '/api/v1/gateway/models') return res(opts.models ?? MODELS);
      if (key === 'POST /api/v1/knowledge-bases') return res({ ...TABLES_KB, ...(body as object), id: 'kb3', documentCount: 0 }, 201);
      if (url === '/api/v1/knowledge-bases') {
        return opts.basesFail ? res({ error: { code: 'INTERNAL', message: 'Database unavailable' } }, 500) : res({ data: opts.bases ?? [DOCS_KB, TABLES_KB] });
      }
      if (key === 'PATCH /api/v1/agents/a1') return res({ ...AGENT, updatedAt: '2026-12-02T00:00:00Z' });
      if (key === 'POST /api/v1/knowledge-bases/kb1/search') {
        return res({ data: [{ chunkId: 'c1', documentId: 'd1', filename: 'refunds.md', content: 'Refunds take 5 days.', score: 0.8 }], dropped: [], stages: {} });
      }
      throw new Error(`Unexpected fetch: ${key}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/agents/a1']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/agents/:id" element={<AgentEditorPage />} />
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

/** The card of one attached base. */
const card = (name: string) => screen.findByRole('region', { name: `Knowledge base ${name}` });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The text of every option in a select. */
const optionNames = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);

describe('AgentEditorPage model pickers', () => {
  it('offers only chat models as the agent model, rerank models as the reranker and decision models as the decision model', async () => {
    setup();
    const c = await card('Product docs');
    await within(c).findByRole('option', { name: 'decider-1' });
    expect(optionNames(screen.getByLabelText('Model'))).toEqual(["Prompt's default model", 'gpt-4o-mini']);
    expect(optionNames(within(c).getByLabelText('Reranker'))).toEqual(['Off', 'jina-v3']);
    expect(optionNames(within(c).getByLabelText('Decision model'))).toEqual(['Off', 'decider-1']);
  });

  it('says how to register a model when a picker has none of its kind', async () => {
    setup({ models: [{ id: 'm-embed', publicName: 'text-embedding-3-small', kind: 'embedding' }] });
    const c = await card('Product docs');
    await waitFor(() => expect(within(c).getByText(/Register a decision model in Gateway → Models/)).toBeTruthy());
    expect(screen.getByText(/Register a chat model in Gateway → Models/)).toBeTruthy();
    // The reranker needs the team's own Jina key first.
    expect(within(c).getByText(/Add a Jina, Cohere or OpenRouter connection in Gateway → Connections, then register a rerank model on it/)).toBeTruthy();
    expect(optionNames(within(c).getByLabelText('Reranker'))).toEqual(['Off']);
  });
});

describe('AgentEditorPage knowledge builder', () => {
  it('shows each attached base with its kind, model, chunking method, tool name and a link to it', async () => {
    setup();
    const c = await card('Product docs');
    expect(within(c).getByText('search_product_docs')).toBeTruthy();
    expect(within(c).getByText(/text-embedding-3-small/)).toBeTruthy();
    expect(within(c).getByText(/Markdown headings/)).toBeTruthy();
    expect(within(c).getByText('Documents')).toBeTruthy();
    expect(within(c).getByRole('link', { name: 'Open base' }).getAttribute('href')).toBe('/knowledge/kb1');
  });

  it('saves each card’s results, reranker, decision model and threshold', async () => {
    const calls = setup();
    const c = await card('Product docs');
    await within(c).findByRole('option', { name: 'decider-1' });
    expect(within(c).queryByLabelText('Threshold')).toBeNull();

    fireEvent.change(within(c).getByLabelText('Results to return'), { target: { value: '8' } });
    fireEvent.change(within(c).getByLabelText('Reranker'), { target: { value: 'm-rerank' } });
    fireEvent.change(within(c).getByLabelText('Decision model'), { target: { value: 'm-dec' } });
    fireEvent.change(within(c).getByLabelText('Threshold'), { target: { value: '0.7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((x) => x.method === 'PATCH')).toBe(true));
    expect((calls.find((x) => x.method === 'PATCH')!.body as { knowledgeBases: unknown }).knowledgeBases).toEqual([
      { knowledgeBaseId: 'kb1', topK: 8, rerankModelId: 'm-rerank', deciderModelId: 'm-dec', deciderThreshold: 0.7 },
    ]);
  });

  it('shows RERANK_PROBE_FAILED next to the reranker field', async () => {
    setup({
      overrides: {
        'PATCH /api/v1/agents/a1': () =>
          res({ error: { code: 'RERANK_PROBE_FAILED', message: '"jina-v3" could not rerank: invalid API key' } }, 400),
      },
    });
    const c = await card('Product docs');
    await within(c).findByRole('option', { name: 'jina-v3' });
    fireEvent.change(within(c).getByLabelText('Reranker'), { target: { value: 'm-rerank' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await within(c).findByText('"jina-v3" could not rerank: invalid API key')).toBeTruthy();
  });

  it('tests a search with the card’s unsaved settings', async () => {
    const calls = setup();
    const c = await card('Product docs');
    fireEvent.change(within(c).getByLabelText('Results to return'), { target: { value: '3' } });
    await within(c).findByRole('option', { name: 'jina-v3' });
    fireEvent.change(within(c).getByLabelText('Reranker'), { target: { value: 'm-rerank' } });
    fireEvent.change(within(c).getByLabelText('Test question'), { target: { value: 'How long do refunds take?' } });
    fireEvent.click(within(c).getByRole('button', { name: 'Test' }));

    expect(await within(c).findByText('Refunds take 5 days.')).toBeTruthy();
    expect(calls.find((x) => x.url === '/api/v1/knowledge-bases/kb1/search')!.body).toEqual({
      query: 'How long do refunds take?', topK: 3, rerankModelId: 'm-rerank', deciderModelId: null, deciderThreshold: 0.5,
    });
    expect(calls.some((x) => x.method === 'PATCH')).toBe(false);
  });

  it('shows DECISIONS_UNSUPPORTED next to the decision model field', async () => {
    setup({
      overrides: {
        'PATCH /api/v1/agents/a1': () =>
          res({ error: { code: 'DECISIONS_UNSUPPORTED', message: 'This model does not support the Decisions API: wrong provider.' } }, 400),
      },
    });
    const c = await card('Product docs');
    await within(c).findByRole('option', { name: 'decider-1' });
    fireEvent.change(within(c).getByLabelText('Decision model'), { target: { value: 'm-dec' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await within(c).findByText('This model does not support the Decisions API: wrong provider.')).toBeTruthy();
  });

  it('attaches a tables base from the dialog with search settings off, and detaches a card', async () => {
    const calls = setup();
    await card('Product docs');
    fireEvent.click(screen.getByRole('button', { name: 'Attach knowledge base' }));
    fireEvent.click(await screen.findByRole('button', { name: /Orders/ }));
    const orders = await card('Orders');
    expect(within(orders).getByText('query_orders')).toBeTruthy();
    expect(within(orders).queryByLabelText('Reranker')).toBeNull();

    fireEvent.click(within(await card('Product docs')).getByRole('button', { name: 'Detach' }));
    expect(screen.queryByRole('region', { name: 'Knowledge base Product docs' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((x) => x.method === 'PATCH')).toBe(true));
    expect((calls.find((x) => x.method === 'PATCH')!.body as { knowledgeBases: unknown }).knowledgeBases).toEqual([
      { knowledgeBaseId: 'kb2', topK: 5, rerankModelId: null, deciderModelId: null, deciderThreshold: 0.5 },
    ]);
  });

  it('creates a base from the builder and attaches it, without saving the agent', async () => {
    const calls = setup();
    await card('Product docs');
    fireEvent.click(screen.getByRole('button', { name: 'Attach knowledge base' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New knowledge base' }));
    const dialog = await screen.findByRole('dialog', { name: 'New knowledge base' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /Tables/ }));
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Invoices' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));

    const invoices = await card('Invoices');
    expect(within(invoices).getByText('query_invoices')).toBeTruthy();
    expect(calls.find((x) => x.method === 'POST')!.body).toEqual({ kind: 'tables', name: 'Invoices', description: '' });
    expect(calls.some((x) => x.method === 'PATCH')).toBe(false);
  });

  it('shows an error on a card, not documents settings, when the base list fails to load', async () => {
    setup({ basesFail: true });
    const c = await card('Product docs');
    expect(await within(c).findByText('Could not load this knowledge base, so its search settings are hidden. Reload the page to try again.')).toBeTruthy();
    expect(within(c).queryByLabelText('Reranker')).toBeNull();
    expect(within(c).queryByText('Documents')).toBeNull();
  });

  it('never sends an empty results count or threshold: it keeps the last valid value', async () => {
    const calls = setup();
    const c = await card('Product docs');
    await within(c).findByRole('option', { name: 'decider-1' });
    fireEvent.change(within(c).getByLabelText('Decision model'), { target: { value: 'm-dec' } });
    fireEvent.change(within(c).getByLabelText('Results to return'), { target: { value: '' } });
    expect(within(c).getByText('Enter a whole number from 1 to 20.')).toBeTruthy();
    fireEvent.change(within(c).getByLabelText('Threshold'), { target: { value: '' } });
    expect(within(c).getByText('Enter a number from 0 to 1.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((x) => x.method === 'PATCH')).toBe(true));
    expect((calls.find((x) => x.method === 'PATCH')!.body as { knowledgeBases: unknown }).knowledgeBases).toEqual([
      { knowledgeBaseId: 'kb1', topK: 5, rerankModelId: null, deciderModelId: 'm-dec', deciderThreshold: 0.5 },
    ]);
  });
});

describe('AgentEditorPage lead capture', () => {
  const LEAD_AGENT = {
    ...AGENT,
    leadCapture: true,
    leadSettings: { contact: 'email', fields: [{ key: 'compnay', label: 'Compnay', hint: 'Company name', required: false }] },
  };

  it('does not send a hidden, unfinished field once the switch is turned off', async () => {
    const calls = setup();
    fireEvent.click(await screen.findByTestId('lead-capture-enabled'));
    fireEvent.click(screen.getByRole('button', { name: 'Add field' }));
    fireEvent.click(screen.getByTestId('lead-capture-enabled'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((x) => x.method === 'PATCH')).toBe(true));
    const body = calls.find((x) => x.method === 'PATCH')!.body as Record<string, unknown>;
    expect(body['leadCapture']).toBe(false);
    expect(body['leadSettings']).toBeUndefined();
  });

  it('saves the live chat switch and wait limit with the agent, and warns while lead capture is off', async () => {
    const calls = setup();
    fireEvent.click(await screen.findByRole('switch', { name: 'Live chat with your team' }));
    expect(screen.getByText("Visitors who miss your team can't leave their contact details.")).toBeTruthy();
    fireEvent.click(screen.getByTestId('lead-capture-enabled'));
    expect(screen.queryByText("Visitors who miss your team can't leave their contact details.")).toBeNull();
    fireEvent.change(screen.getByLabelText('Wait limit (seconds)'), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((x) => x.method === 'PATCH')).toBe(true));
    const body = calls.find((x) => x.method === 'PATCH')!.body as Record<string, unknown>;
    expect(body['liveChat']).toBe(true);
    expect(body['liveChatWaitSeconds']).toBe(90);
  });

  it('lists request_human as a built-in tool while live chat is on', async () => {
    setup({ agent: { ...AGENT, liveChat: true, liveChatWaitSeconds: 120 } });
    expect(await screen.findByText('request_human')).toBeTruthy();
    cleanup();
    setup();
    await screen.findByRole('switch', { name: 'Live chat with your team' });
    expect(screen.queryByText('request_human')).toBeNull();
  });

  it('does not save a wait limit outside 30-600 and says why', async () => {
    const calls = setup();
    fireEvent.click(await screen.findByRole('switch', { name: 'Live chat with your team' }));
    fireEvent.change(screen.getByLabelText('Wait limit (seconds)'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Fix the wait limit under Live chat with your team.')).toBeTruthy();
    expect(screen.getByText('Enter a whole number of seconds from 30 to 600.')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.some((x) => x.method === 'PATCH')).toBe(false);
  });

  it('keeps a saved field’s key when its label is corrected, and derives a new field’s key from its label', async () => {
    const calls = setup({ agent: LEAD_AGENT });
    fireEvent.change(await screen.findByLabelText('Label'), { target: { value: 'Company' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add field' }));
    fireEvent.change(screen.getAllByLabelText('Label')[1]!, { target: { value: 'Team size' } });
    fireEvent.change(screen.getAllByLabelText('What the agent should ask for')[1]!, { target: { value: 'How many people' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((x) => x.method === 'PATCH')).toBe(true));
    const body = calls.find((x) => x.method === 'PATCH')!.body as { leadSettings: { fields: Array<Record<string, unknown>> } };
    expect(body.leadSettings.fields).toEqual([
      { key: 'compnay', label: 'Company', hint: 'Company name', required: false },
      { key: 'team_size', label: 'Team size', hint: 'How many people', required: false },
    ]);
  });
});
