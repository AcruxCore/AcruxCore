// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import { TablesPanel } from './TablesPanel';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

const TABLE = {
  id: 'd1', knowledgeBaseId: 'kb1', filename: 'orders.csv', mimeType: 'text/csv', sizeBytes: 2048, status: 'ready', error: null, chunkCount: 0,
  contentHash: 'h1', tableName: 'orders', columns: [{ name: 'city', type: 'VARCHAR' }, { name: 'orders', type: 'BIGINT' }], rowCount: 120,
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
};

function setup(query: (sql: string) => Response) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url === '/api/v1/knowledge-bases/kb1/documents') return res({ data: [TABLE] });
      if (url === '/api/v1/knowledge-bases/kb1/query') return query((body as { sql: string }).sql);
      if (url.startsWith('/api/v1/knowledge-bases/kb1/documents/d1/rows')) {
        return res({ columns: TABLE.columns, rows: [['Lahore', 12]], rowCount: 120, truncated: true, contentHash: 'h1' });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <TablesPanel kbId="kb1" canWrite />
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

describe('TablesPanel', () => {
  it('lists each table with its rows, columns and size, and accepts .csv and .xlsx', async () => {
    setup(() => res({}));
    const row = await screen.findByRole('row', { name: /orders/ });
    expect(within(row).getByText('120')).toBeTruthy();
    expect(within(row).getByText('2')).toBeTruthy();
    expect(within(row).getByText('2.0 KB')).toBeTruthy();
    expect((screen.getByTestId('kb-file-input') as HTMLInputElement).accept).toBe('.csv,.xlsx');
    expect(screen.getByText(/Drop \.csv or \.xlsx files here/)).toBeTruthy();
  });

  it('opens a table’s rows when its name is clicked', async () => {
    setup(() => res({}));
    fireEvent.click(await screen.findByRole('button', { name: 'orders' }));
    expect(await screen.findByRole('row', { name: 'Row 1' })).toBeTruthy();
  });

  it('runs a query and shows the result grid', async () => {
    const calls = setup(() =>
      res({ columns: [{ name: 'city', type: 'VARCHAR' }, { name: 'total', type: 'HUGEINT' }], rows: [['Lahore', '9007199254740993']], rowCount: 1, truncated: false }),
    );
    await screen.findByRole('row', { name: /orders/ });
    fireEvent.change(screen.getByLabelText('SQL'), { target: { value: 'SELECT city, sum(orders) AS total FROM orders GROUP BY city' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run query' }));

    const grid = await screen.findByTestId('sql-result');
    expect(within(grid).getByText('total')).toBeTruthy();
    expect(within(grid).getByText('9007199254740993')).toBeTruthy();
    expect(screen.getByText('1 row')).toBeTruthy();
    expect(calls.find((c) => c.url.endsWith('/query'))!.body).toEqual({ sql: 'SELECT city, sum(orders) AS total FROM orders GROUP BY city' });
  });

  it('shows the error of a query that fails', async () => {
    setup(() => res({ error: { code: 'SQL_NOT_SELECT', message: 'Only one SELECT statement is allowed.' } }, 400));
    await screen.findByRole('row', { name: /orders/ });
    fireEvent.change(screen.getByLabelText('SQL'), { target: { value: 'DELETE FROM orders' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run query' }));

    expect(await screen.findByText('Only one SELECT statement is allowed.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('sql-result')).toBeNull());
  });
});
