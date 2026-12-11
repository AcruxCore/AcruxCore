// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolVersion } from '@/api';
import { ToolTestPanel } from './ToolTestPanel';

/** A response object shaped exactly the way `api()` reads it — no real fetch involved. */
function fakeResponse(body: unknown, status = 200): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const HTTP_VERSION: ToolVersion = {
  id: 'v-2',
  toolId: 'tool-1',
  description: 'Looks up a repair order.',
  changelog: null,
  source: 'dashboard',
  versionNumber: 2,
  parametersSchema: { type: 'object', properties: { order: { type: 'string' } }, required: ['order'] },
  executor: { type: 'http', method: 'GET', url: 'https://shop.example/orders/{{arg.order}}.json' },
  createdBy: 'u-1',
  createdAt: '2026-12-11T00:00:00.000Z',
};

const ORDER = { status: 'Ready for collection', ready_on: '2026-12-12' };

function renderPanel() {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <ToolTestPanel toolId="tool-1" versionNumbers={[2, 1]} defaultVersion={2} />
    </QueryClientProvider>,
  );
}

/** Routes the panel's two requests; returns the mock so a test can read what was sent. */
function stubFetch(version: ToolVersion, execute: () => Response) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === '/api/v1/tools/tool-1/versions/2') return fakeResponse(version);
    if (url === '/api/v1/tools/tool-1/execute') return execute();
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function executeCalls(fetchMock: ReturnType<typeof stubFetch>) {
  return fetchMock.mock.calls.filter(([url]) => url === '/api/v1/tools/tool-1/execute');
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ToolTestPanel', () => {
  it('sends the typed value to the chosen version and shows the status and reply', async () => {
    const fetchMock = stubFetch(HTTP_VERSION, () =>
      fakeResponse({ result: ORDER, status: 200, latencyMs: 84, toolVersionId: 'v-2' }),
    );
    renderPanel();

    fireEvent.change(await screen.findByLabelText('order'), { target: { value: '1042' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send test request' }));

    await waitFor(() => expect(screen.getByText('200')).toBeTruthy());
    expect(screen.getByText(/Ready for collection/)).toBeTruthy();
    expect(screen.getByText('84 ms')).toBeTruthy();
    const [, init] = executeCalls(fetchMock)[0]!;
    expect(JSON.parse(String(init?.body))).toEqual({ arguments: { order: '1042' }, versionNumber: 2 });
  });

  it('asks for a required value instead of sending an empty one', async () => {
    const fetchMock = stubFetch(HTTP_VERSION, () => fakeResponse({}));
    renderPanel();

    await screen.findByLabelText('order');
    fireEvent.click(screen.getByRole('button', { name: 'Send test request' }));

    expect(await screen.findByText('Fill in "order": the tool requires it.')).toBeTruthy();
    expect(executeCalls(fetchMock)).toHaveLength(0);
  });

  it('shows the failure the server classified, beside the reply it got', async () => {
    stubFetch(HTTP_VERSION, () =>
      fakeResponse({
        result: { message: 'Not found' },
        status: 404,
        latencyMs: 40,
        toolVersionId: 'v-2',
        error: { type: 'http_error', message: 'Upstream answered 404' },
      }),
    );
    renderPanel();

    fireEvent.change(await screen.findByLabelText('order'), { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send test request' }));

    expect(await screen.findByText('Upstream answered 404')).toBeTruthy();
    expect(screen.getByText('404')).toBeTruthy();
  });

  it('explains that a client tool is tested from your own code', async () => {
    stubFetch({ ...HTTP_VERSION, executor: { type: 'client' } }, () => fakeResponse({}));
    renderPanel();

    expect(await screen.findByText(/runs in your own code/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send test request' })).toBeNull();
  });
});
