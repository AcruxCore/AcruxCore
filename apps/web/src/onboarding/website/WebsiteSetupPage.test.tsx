// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/auth/AuthContext';
import { ToastProvider } from '@/ui';
import { makePlan } from '@/plan/test-plan';
import { WebsiteSetupPage } from './WebsiteSetupPage';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

const EMBED = {
  publicId: 'emb_abc123',
  enabled: true,
  allowedDomains: ['shop.example', 'www.shop.example'],
  title: '',
  greeting: '',
  color: '#4f46e5',
  messagesPerHour: 20,
  dailyBudgetUsd: 5,
  spentTodayUsd: 0,
  keyActive: true,
};
const SITEMAP = {
  knowledgeBaseId: 'kb1', urls: ['https://shop.example/sitemap.xml'], url: 'https://shop.example/sitemap.xml', maxPages: 200, refreshHours: 168, status: 'running',
  requestedAt: null, startedAt: null, finishedAt: null, lastError: null, lastSummary: null, limitedBy: null,
};

function stubApi(opts: {
  found: string | null;
  role?: string;
  sitemap?: 'error' | 'none';
  embed?: 'error';
  /** Sitemap status; default `running`. */
  sitemapStatus?: 'idle' | 'queued' | 'running';
  /** Document statuses, one list per documents request; the last list repeats. */
  docs?: string[][];
}) {
  let docsCall = 0;
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: opts.role ?? 'owner' });
      if (url === '/api/v1/plan') return res(makePlan('free'));
      if (url === '/api/v1/website-setup/discover') return res({ sitemapUrl: opts.found, tried: [] });
      if (url === '/api/v1/website-setup') return res({ agentId: 'a1', knowledgeBaseId: 'kb1', promptId: 'p1', embed: EMBED }, 201);
      if (url === '/api/v1/knowledge-bases/kb1/sitemap') {
        if (opts.sitemap === 'error') return res({ error: { code: 'INTERNAL', message: 'Something went wrong' } }, 500);
        return res(opts.sitemap === 'none' ? null : { ...SITEMAP, status: opts.sitemapStatus ?? 'running' });
      }
      if (url === '/api/v1/knowledge-bases/kb1/documents') {
        if (opts.docs) {
          const list = opts.docs[Math.min(docsCall++, opts.docs.length - 1)]!;
          return res({ data: list.map((status, i) => ({ id: `d${i}`, status })) });
        }
        return res({ data: [{ id: 'd1', status: 'ready' }, { id: 'd2', status: 'ready' }, { id: 'd3', status: 'processing' }] });
      }
      if (url === '/api/v1/agents/a1/embed') {
        if (opts.embed === 'error') return res({ error: { code: 'NOT_FOUND', message: 'Agent not found' } }, 404);
        return res(EMBED);
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }),
  );
  return calls;
}

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/setup/website']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/setup/website" element={<WebsiteSetupPage />} />
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function submitAddress(address: string) {
  fireEvent.change(await screen.findByLabelText('Website address'), { target: { value: address } });
  fireEvent.click(screen.getByRole('button', { name: 'Create my assistant' }));
}

afterEach(() => {
  localStorage.clear();
  cleanup();
  vi.unstubAllGlobals();
});

describe('WebsiteSetupPage', () => {
  it('asks for the sitemap when the site has none, then builds the assistant with it', async () => {
    const calls = stubApi({ found: null });
    renderPage();
    await submitAddress('shop.example');
    const field = await screen.findByLabelText('Sitemap address');
    expect(screen.getByTestId('setup-sitemap').textContent).toContain('We could not find a list of your pages (a sitemap) on this site.');
    expect(calls.some((c) => c.url === '/api/v1/website-setup')).toBe(false);

    fireEvent.change(field, { target: { value: 'shop.example/pages.xml' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create my assistant' }));
    await screen.findByTestId('setup-snippet');
    expect(calls.find((c) => c.url === '/api/v1/website-setup')?.body).toEqual({ siteUrl: 'shop.example', sitemapUrl: 'https://shop.example/pages.xml' });
  });

  it('builds the assistant at once when the sitemap is found, and shows progress, the snippet and the platform notes', async () => {
    const calls = stubApi({ found: 'https://shop.example/sitemap.xml' });
    renderPage();
    await submitAddress('shop.example');

    const snippet = await screen.findByTestId('setup-snippet');
    expect(calls.find((c) => c.url === '/api/v1/website-setup')?.body).toEqual({ siteUrl: 'shop.example', sitemapUrl: 'https://shop.example/sitemap.xml' });
    expect(snippet.textContent).toContain(`<script src="${window.location.origin}/widget.js" data-agent="emb_abc123" async></script>`);
    expect(within(snippet).getByRole('button', { name: /Copy code/ })).toBeTruthy();
    expect(snippet.textContent).toContain('The chat works only on shop.example and www.shop.example.');
    const platforms = within(snippet).getByTestId('setup-platforms').textContent ?? '';
    for (const p of ['WordPress', 'Shopify', 'Wix', 'Squarespace', 'Webflow']) expect(platforms).toContain(p);
    expect(within(snippet).getByRole('link', { name: 'Read the full guide' }).getAttribute('href')).toBe(
      'https://docs.acruxcore.com/docs/guides/add-an-ai-assistant-to-your-website',
    );

    await waitFor(() => expect(screen.getByTestId('setup-progress').textContent).toContain('Reading your pages: 2 pages ready so far.'));
    expect(screen.getByRole('button', { name: 'Try your assistant on this page' })).toBeTruthy();
  });

  it('shows the API\'s reason when the setup is refused, and stays on step 1', async () => {
    stubApi({ found: 'https://shop.example/sitemap.xml' });
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const inner = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      url === '/api/v1/website-setup'
        ? res({ error: { code: 'NO_CHAT_MODEL', message: 'Add a chat model first, or connect a provider key.' } }, 400)
        : inner(url, init),
    );
    renderPage();
    await submitAddress('shop.example');
    expect((await screen.findByRole('alert')).textContent).toContain('Add a chat model first, or connect a provider key.');
    expect(screen.queryByTestId('setup-snippet')).toBeNull();
  });

  it('tells a member who cannot run the setup to ask an owner or admin', async () => {
    stubApi({ found: null, role: 'editor' });
    renderPage();
    expect((await screen.findByTestId('website-ask-admin')).textContent).toBe('Ask a team owner or admin to add the assistant to your website.');
    expect(screen.queryByLabelText('Website address')).toBeNull();
  });

  it('says so when the progress cannot be read, and links to the Knowledge page', async () => {
    stubApi({ found: 'https://shop.example/sitemap.xml', sitemap: 'error' });
    renderPage();
    await submitAddress('shop.example');
    const err = await screen.findByTestId('setup-progress-error');
    expect(err.textContent).toBe('Could not check on your pages: Something went wrong. See them on the Knowledge page.');
    expect(within(err).getByRole('link', { name: 'Knowledge' }).getAttribute('href')).toBe('/knowledge');
  });

  it('says so when the knowledge base has no website, and links to the Knowledge page', async () => {
    stubApi({ found: 'https://shop.example/sitemap.xml', sitemap: 'none' });
    renderPage();
    await submitAddress('shop.example');
    const none = await screen.findByTestId('setup-progress-none');
    expect(none.textContent).toBe('This knowledge base has no website to read. Add one on the Knowledge page.');
    expect(within(none).getByRole('link', { name: 'Knowledge' }).getAttribute('href')).toBe('/knowledge');
  });

  it('says so when the widget code cannot be loaded, and links to Agents', async () => {
    stubApi({ found: 'https://shop.example/sitemap.xml', embed: 'error' });
    renderPage();
    await submitAddress('shop.example');
    const err = await screen.findByTestId('setup-snippet-error');
    expect(err.textContent).toBe("Could not load the code for your website: Agent not found. It is on your agent's Embed tab, under Agents.");
    expect(within(err).getByRole('link', { name: 'Agents' }).getAttribute('href')).toBe('/agents');
  });

  async function progressText(): Promise<string> {
    renderPage();
    await submitAddress('shop.example');
    return (await screen.findByTestId('setup-progress')).textContent ?? '';
  }

  it('keeps showing the running line when the sitemap is idle but a page is still being read', async () => {
    stubApi({ found: 'https://shop.example/sitemap.xml', sitemapStatus: 'idle', docs: [['ready', 'ready', 'pending', 'processing']] });
    await progressText();
    await waitFor(() => expect(screen.getByTestId('setup-progress').textContent).toContain('Reading your pages: 2 pages ready so far.'));
    expect(screen.getByTestId('setup-progress').textContent).not.toContain('Done');
  });

  it('says Done once the sitemap is idle and every page has settled, polling the pages until then', async () => {
    stubApi({ found: 'https://shop.example/sitemap.xml', sitemapStatus: 'idle', docs: [['ready', 'pending'], ['ready', 'ready']] });
    await progressText();
    await waitFor(() => expect(screen.getByTestId('setup-progress').textContent).toContain('Reading your pages: 1 page ready so far.'));
    await waitFor(() => expect(screen.getByTestId('setup-progress').textContent).toContain('Done: 2 pages ready.'), { timeout: 5000 });
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  it('adds one line with the Knowledge link when a page failed', async () => {
    stubApi({ found: 'https://shop.example/sitemap.xml', sitemapStatus: 'idle', docs: [['ready', 'ready', 'failed']] });
    await progressText();
    const done = await screen.findByText(/Done: 2 pages ready\./);
    expect(done).toBeTruthy();
    const line = await screen.findByTestId('setup-progress-unread');
    expect(line.textContent).toBe('1 page could not be read. See them on the Knowledge page.');
    expect(within(line).getByRole('link', { name: 'Knowledge' }).getAttribute('href')).toBe('/knowledge');
  });

  it('counts pages that need content as unread, in the plural', async () => {
    stubApi({ found: 'https://shop.example/sitemap.xml', sitemapStatus: 'idle', docs: [['ready', 'failed', 'needs_content']] });
    await progressText();
    expect((await screen.findByTestId('setup-progress-unread')).textContent).toContain('2 pages could not be read.');
  });

  it('stores the website path when the setup succeeds, so Get started stays on it', async () => {
    stubApi({ found: 'https://shop.example/sitemap.xml' });
    renderPage();
    await submitAddress('shop.example');
    await screen.findByTestId('setup-snippet');
    expect(localStorage.getItem('acx.setupPath.t')).toBe('website');
  });
});
