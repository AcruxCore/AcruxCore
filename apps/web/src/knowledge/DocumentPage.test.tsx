// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import { AuthProvider } from '@/auth/AuthContext';
import { DocumentPage } from './DocumentPage';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => (body === undefined ? '' : JSON.stringify(body)) } as unknown as Response;
}

const me = (role: string) => ({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role });
const DOC = {
  id: 'd1', knowledgeBaseId: 'kb1', filename: 'faq.md', mimeType: 'text/markdown', sizeBytes: 20, status: 'ready', error: null,
  chunkCount: 2, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', text: 'Refunds take 5 days.',
};
const CHUNKS = [
  { id: 'c1', position: 0, content: 'Refunds take 5 days.', tokenCount: 6, edited: false },
  { id: 'c2', position: 1, content: 'Shipping is free.', tokenCount: 4, edited: true },
];
const BASE = '/api/v1/knowledge-bases/kb1/documents/d1';

function setup(role = 'owner', overrides: Record<string, (init?: RequestInit) => Response> = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const key = `${method} ${url}`;
      if (overrides[key]) return overrides[key]!(init);
      if (url === '/api/v1/auth/me') return res(me(role));
      if (key === `GET ${BASE}`) return res(DOC);
      if (key === `GET ${BASE}/chunks`) return res({ data: CHUNKS });
      if (method === 'PATCH' && url === BASE) return res({ ...DOC, status: 'pending' });
      if (method === 'PATCH') return res({ ...CHUNKS[0], content: 'Refunds take 3 days.' });
      if (method === 'DELETE') return res(undefined, 204);
      throw new Error(`Unexpected fetch: ${key}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/knowledge/kb1/documents/d1']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/knowledge/:id/documents/:docId" element={<DocumentPage />} />
            </Routes>
          </AuthProvider>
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

describe('DocumentPage', () => {
  it('follows a re-embed: chunks refresh when the document turns ready', async () => {
    let docReads = 0;
    setup('owner', {
      [`GET ${BASE}`]: () => res({ ...DOC, status: ++docReads < 2 ? 'processing' : 'ready' }),
      [`GET ${BASE}/chunks`]: () =>
        res({ data: docReads < 2 ? CHUNKS : [{ id: 'c9', position: 0, content: 'Brand new chunk.', tokenCount: 3, edited: false }] }),
    });
    await screen.findByText('Shipping is free.');
    expect(await screen.findByText('Brand new chunk.', undefined, { timeout: 8000 })).toBeTruthy();
  }, 10000);

  it('locks every edit control while the document is busy', async () => {
    setup('owner', { [`GET ${BASE}`]: () => res({ ...DOC, status: 'processing' }) });
    const textbox = (await screen.findByLabelText('Document text')) as HTMLTextAreaElement;
    await screen.findByText('Shipping is free.');
    expect(textbox.readOnly).toBe(true);
    expect((screen.getByLabelText('File name') as HTMLInputElement).readOnly).toBe(true);
    expect((screen.getByRole('button', { name: 'Save text' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Rename' }) as HTMLButtonElement).disabled).toBe(true);
    for (const b of screen.getAllByRole('button', { name: /Edit chunk|Delete chunk/ })) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the page and the typed text when a poll fails', async () => {
    let reads = 0;
    setup('owner', {
      [`GET ${BASE}`]: () => {
        reads += 1;
        if (reads === 1) return res({ ...DOC, status: 'processing' });
        return res({ error: { code: 'INTERNAL', message: 'boom' } }, 500);
      },
    });
    await screen.findByLabelText('Document text');
    await waitFor(() => expect(reads).toBeGreaterThan(1), { timeout: 5000 });
    expect(screen.queryByText('Document not found')).toBeNull();
    expect(screen.getByLabelText('Document text')).toBeTruthy();
  }, 8000);

  it('shows the text and chunks, and Save sends the new text', async () => {
    const calls = setup();
    const textbox = (await screen.findByLabelText('Document text')) as HTMLTextAreaElement;
    expect(textbox.value).toBe('Refunds take 5 days.');
    expect(await screen.findByText('Shipping is free.')).toBeTruthy();
    expect(screen.getByText('edited')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save text' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Saving splits the document again and re-embeds it\. Edits made to single chunks below are replaced\./)).toBeTruthy();

    fireEvent.change(textbox, { target: { value: 'Refunds take 3 days.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save text' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.url === BASE)).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ text: 'Refunds take 3 days.' });
  });

  it('edits a chunk inline and deletes one only after the confirm dialog', async () => {
    const calls = setup();
    await screen.findByText('Shipping is free.');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit chunk' })[0]!);
    fireEvent.change(screen.getByLabelText('Chunk text'), { target: { value: 'Refunds take 3 days.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save chunk' }));
    await waitFor(() => expect(calls.some((c) => c.url === `${BASE}/chunks/c1` && c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.url === `${BASE}/chunks/c1`)!.body).toEqual({ content: 'Refunds take 3 days.' });

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete chunk' })[1]!);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete chunk' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === `${BASE}/chunks/c2`)).toBe(true));
  });

  it('shows the server message when a save is refused as busy', async () => {
    setup('owner', {
      [`PATCH ${BASE}`]: () => res({ error: { code: 'DOCUMENT_BUSY', message: 'This document is still being processed.' } }, 409),
    });
    const textbox = await screen.findByLabelText('Document text');
    fireEvent.change(textbox, { target: { value: 'changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save text' }));
    expect(await screen.findAllByText('This document is still being processed.')).toBeTruthy();
  });

  it('is read-only for viewers', async () => {
    setup('viewer');
    const textbox = (await screen.findByLabelText('Document text')) as HTMLTextAreaElement;
    await screen.findByText('Shipping is free.');
    expect(textbox.readOnly).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save text' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit chunk' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete chunk' })).toBeNull();
  });
  it('keeps unsaved text edits when the file name is renamed, and an unsaved name when the text is saved', async () => {
    // A save changes the document's updatedAt, so the page reads a new server copy.
    let server = { ...DOC };
    const calls = setup('owner', {
      [`GET ${BASE}`]: () => res(server),
      [`PATCH ${BASE}`]: (init) => {
        const body = JSON.parse(String(init!.body)) as { filename?: string; text?: string };
        server = { ...server, ...body, updatedAt: new Date(Date.parse(server.updatedAt) + 1000).toISOString() };
        return res(server);
      },
    });
    const textbox = (await screen.findByLabelText('Document text')) as HTMLTextAreaElement;
    const name = screen.getByLabelText('File name') as HTMLInputElement;

    fireEvent.change(textbox, { target: { value: 'Refunds take 3 days.' } });
    fireEvent.change(name, { target: { value: 'refunds.md' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.url === BASE).length).toBeGreaterThanOrEqual(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(name.value).toBe('refunds.md');
    expect(textbox.value).toBe('Refunds take 3 days.');

    fireEvent.change(name, { target: { value: 'refund-policy.md' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save text' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.url === BASE).length).toBeGreaterThanOrEqual(3));
    await new Promise((r) => setTimeout(r, 20));
    expect(textbox.value).toBe('Refunds take 3 days.');
    expect(name.value).toBe('refund-policy.md');
  });
});
