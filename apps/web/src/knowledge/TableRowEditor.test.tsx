// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeDocument } from '@/api';
import { ToastProvider } from '@/ui';
import { TableRowEditor } from './TableRowEditor';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => (body === undefined ? '' : JSON.stringify(body)) } as unknown as Response;
}

const COLUMNS = [
  { name: 'city', type: 'VARCHAR' },
  { name: 'orders', type: 'BIGINT' },
];
const TABLE = {
  id: 'd1', knowledgeBaseId: 'kb1', filename: 'orders.csv', mimeType: 'text/csv', sizeBytes: 40, status: 'ready', error: null, chunkCount: 0,
  contentHash: 'h1', tableName: 'orders', columns: COLUMNS, rowCount: 2, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
} as KnowledgeDocument;
const ROWS = '/api/v1/knowledge-bases/kb1/documents/d1/rows';

const LONG = 'x'.repeat(500);

function setup(overrides: Record<string, () => Response> = {}, firstRow: unknown[] = ['Lahore', 12]) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const path = url.split('?')[0]!;
      const key = `${method} ${path}`;
      if (overrides[key]) return overrides[key]!();
      if (key === `GET ${ROWS}`) return res({ columns: COLUMNS, rows: [firstRow, ['Oslo', 3]], rowCount: 2, truncated: false, contentHash: 'h1' });
      if (method === 'POST' || method === 'PATCH' || method === 'DELETE') return res({ ...TABLE, contentHash: 'h2' });
      throw new Error(`Unexpected fetch: ${key}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <TableRowEditor kbId="kb1" table={TABLE} canWrite />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

const rowOf = async (n: number) => (await screen.findByRole('row', { name: `Row ${n}` }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TableRowEditor', () => {
  it('shows a page of rows with the row number of each', async () => {
    const calls = setup();
    const first = await rowOf(1);
    expect(within(first).getByText('Lahore')).toBeTruthy();
    expect(within(first).getByText('12')).toBeTruthy();
    expect(calls.find((c) => c.method === 'GET')!.url).toBe(`${ROWS}?limit=50&offset=0`);
  });

  it('adds a row with the table’s hash', async () => {
    const calls = setup();
    await rowOf(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add row' }));
    const draft = screen.getByRole('row', { name: 'New row' });
    fireEvent.change(within(draft).getByLabelText('city'), { target: { value: 'Lima' } });
    fireEvent.change(within(draft).getByLabelText('orders'), { target: { value: '7' } });
    fireEvent.click(within(draft).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: ROWS, body: { values: { city: 'Lima', orders: '7' }, expectedHash: 'h1' } });
  });

  it('edits a row in place, sending only the columns that changed', async () => {
    const calls = setup();
    fireEvent.click(within(await rowOf(2)).getByRole('button', { name: 'Edit row 2' }));
    const row = screen.getByRole('row', { name: 'Row 2' });
    fireEvent.change(within(row).getByLabelText('orders'), { target: { value: '4' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({ url: `${ROWS}/1`, body: { values: { orders: '4' }, expectedHash: 'h1' } });
  });

  it('deletes a row after confirming', async () => {
    const calls = setup();
    fireEvent.click(within(await rowOf(1)).getByRole('button', { name: 'Delete row 1' }));
    fireEvent.click(await screen.findByTestId('confirm-destructive'));

    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    expect(calls.find((c) => c.method === 'DELETE')!.url).toBe(`${ROWS}/0?expectedHash=h1`);
  });

  it('reloads the table when someone else changed it first', async () => {
    const calls = setup({
      [`PATCH ${ROWS}/0`]: () => res({ error: { code: 'TABLE_CHANGED', message: 'The table changed since you loaded it.' } }, 409),
    });
    fireEvent.click(within(await rowOf(1)).getByRole('button', { name: 'Edit row 1' }));
    const row = screen.getByRole('row', { name: 'Row 1' });
    fireEvent.change(within(row).getByLabelText('city'), { target: { value: 'Karachi' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Someone else changed this table; it has been reloaded.')).toBeTruthy();
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET').length).toBeGreaterThanOrEqual(2));
    expect(within(await rowOf(1)).getByText('Lahore')).toBeTruthy();
  });

  it('shows a value the column cannot hold next to the row', async () => {
    setup({
      [`PATCH ${ROWS}/0`]: () => res({ error: { code: 'ROW_INVALID', message: 'The value for column "orders" is not a valid BIGINT: it must be a whole number.' } }, 400),
    });
    fireEvent.click(within(await rowOf(1)).getByRole('button', { name: 'Edit row 1' }));
    const row = screen.getByRole('row', { name: 'Row 1' });
    fireEvent.change(within(row).getByLabelText('orders'), { target: { value: 'many' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('The value for column "orders" is not a valid BIGINT: it must be a whole number.')).toBeTruthy();
    expect(within(screen.getByRole('row', { name: 'Row 1' })).getByLabelText('orders')).toBeTruthy();
  });

  it('keeps a cell that may have been cut at 500 characters read-only, and never sends it', async () => {
    const calls = setup({}, [LONG, 12]);
    fireEvent.click(within(await rowOf(1)).getByRole('button', { name: 'Edit row 1' }));
    const row = screen.getByRole('row', { name: 'Row 1' });
    expect((within(row).getByLabelText('city') as HTMLInputElement).readOnly).toBe(true);
    expect(within(row).getByText('Longer than 500 characters. Change it in the file and upload it again.')).toBeTruthy();
    fireEvent.change(within(row).getByLabelText('orders'), { target: { value: '13' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ values: { orders: '13' }, expectedHash: 'h1' });
  });

  it('keeps a typed new row when someone else changed the table first', async () => {
    setup({ [`POST ${ROWS}`]: () => res({ error: { code: 'TABLE_CHANGED', message: 'The table changed since you loaded it.' } }, 409) });
    await rowOf(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add row' }));
    fireEvent.change(within(screen.getByRole('row', { name: 'New row' })).getByLabelText('city'), { target: { value: 'Lima' } });
    fireEvent.click(within(screen.getByRole('row', { name: 'New row' })).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Someone else changed this table; it has been reloaded.')).toBeTruthy();
    expect((within(screen.getByRole('row', { name: 'New row' })).getByLabelText('city') as HTMLInputElement).value).toBe('Lima');
  });
  it('saves once when Enter is pressed twice while the first save is still on its way', async () => {
    // The server stores the first add and moves the hash on, so a second add with the same
    // expectedHash would come back 409 TABLE_CHANGED.
    let current = 'h1';
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const calls = setup();
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (method === 'GET') return res({ columns: COLUMNS, rows: [['Lahore', 12], ['Oslo', 3]], rowCount: 2, truncated: false, contentHash: current });
      await gate;
      if (body.expectedHash !== current) return res({ error: { code: 'TABLE_CHANGED', message: 'The table changed since you loaded it.' } }, 409);
      current = 'h2';
      return res({ ...TABLE, contentHash: current });
    });
    await rowOf(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add row' }));
    const city = within(screen.getByRole('row', { name: 'New row' })).getByLabelText('city');
    fireEvent.change(city, { target: { value: 'Lima' } });
    fireEvent.keyDown(city, { key: 'Enter' });
    fireEvent.keyDown(city, { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 0));
    release();

    await waitFor(() => expect(screen.queryByRole('row', { name: 'New row' })).toBeNull());
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(screen.queryByText('Someone else changed this table; it has been reloaded.')).toBeNull();
  });
});
