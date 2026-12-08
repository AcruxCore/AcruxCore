// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import { AuthProvider } from '@/auth/AuthContext';
import { KnowledgeDetailPage } from './KnowledgeDetailPage';
import type { PlanStatus } from '@/api';
import { makePlan } from '@/plan/test-plan';

function res(body: unknown, status = 200): Response {
  return { status, ok: status < 400, text: async () => JSON.stringify(body) } as unknown as Response;
}

const SUMMARY = { listed: 120, withoutLastmod: 7, added: 3, updated: 2, unchanged: 110, skipped: 0, removed: 1, needsContent: 1, failed: 1 };
const SITEMAP = {
  knowledgeBaseId: 'kb1', urls: ['https://shop.example/sitemap.xml'], url: 'https://shop.example/sitemap.xml', maxPages: 200, refreshHours: 24, status: 'idle',
  requestedAt: null, startedAt: null, finishedAt: '2026-12-03T10:00:00Z', lastError: null, lastSummary: SUMMARY,
};
const page = (over: Record<string, unknown>) => ({
  id: 'd1', knowledgeBaseId: 'kb1', filename: 'Size guide', mimeType: 'text/markdown', sizeBytes: 10, status: 'ready', error: null,
  chunkCount: 1, source: 'sitemap', sourceUrl: 'https://shop.example/size-guide', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...over,
});

function renderPage(sitemap: unknown, docs: unknown[] = [], plan: PlanStatus = makePlan('none'), onFreeModel = plan.plan !== 'none') {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method !== 'GET') calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'owner' });
      if (url === '/api/v1/knowledge-bases/kb1') {
        return res({ id: 'kb1', kind: 'documents', name: 'Shop', description: '', embeddingModel: 'm', onFreeModel, dimensions: 3, chunkSize: 100, chunkOverlap: 10, documentCount: 1, chunkCount: 1 });
      }
      if (url === '/api/v1/knowledge-bases/kb1/documents') return res({ data: docs });
      if (url === '/api/v1/plan') return res(plan);
      if (url === '/api/v1/knowledge-bases/kb1/sitemap' && method === 'GET') return res(sitemap);
      if (url === '/api/v1/knowledge-bases/kb1/sitemap' && method === 'PUT') return res({ ...SITEMAP, status: 'queued' });
      if (url === '/api/v1/knowledge-bases/kb1/sitemap/crawl') return res({ ...SITEMAP, status: 'queued' });
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/knowledge/kb1']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/knowledge/:id" element={<KnowledgeDetailPage />} />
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

describe('the Website section of a documents base', () => {
  it('saves a sitemap with its page limit and refresh', async () => {
    const calls = renderPage(null);
    const section = await screen.findByRole('region', { name: 'Website' });
    fireEvent.change(within(section).getByLabelText('Sitemap URL'), { target: { value: 'https://shop.example/sitemap.xml' } });
    fireEvent.change(within(section).getByLabelText('Page limit'), { target: { value: '50' } });
    fireEvent.change(within(section).getByLabelText('Refresh'), { target: { value: '168' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save and crawl' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      url: '/api/v1/knowledge-bases/kb1/sitemap',
      method: 'PUT',
      body: { urls: ['https://shop.example/sitemap.xml'], maxPages: 50, refreshHours: 168 },
    });
  });

  it('adds and removes sitemap fields, and saves every sitemap in order', async () => {
    const calls = renderPage(SITEMAP);
    const section = await screen.findByRole('region', { name: 'Website' });
    // One sitemap: nothing to remove.
    expect(within(section).queryByRole('button', { name: /Remove sitemap/ })).toBeNull();
    fireEvent.click(within(section).getByRole('button', { name: '+ Add sitemap' }));
    fireEvent.change(within(section).getByLabelText('Sitemap URL 2'), { target: { value: 'https://shop.example/sitemap-jobs.xml' } });
    fireEvent.click(within(section).getByRole('button', { name: '+ Add sitemap' }));
    fireEvent.change(within(section).getByLabelText('Sitemap URL 3'), { target: { value: 'https://shop.example/sitemap-blog.xml' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Remove sitemap 2' }));
    expect((within(section).getByLabelText('Sitemap URL 2') as HTMLInputElement).value).toBe('https://shop.example/sitemap-blog.xml');
    fireEvent.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.body).toEqual({
      urls: ['https://shop.example/sitemap.xml', 'https://shop.example/sitemap-blog.xml'],
      maxPages: 200,
      refreshHours: 24,
    });
  });

  it('stops offering another sitemap field at the limit', async () => {
    renderPage({ ...SITEMAP, urls: Array.from({ length: 10 }, (_, i) => `https://shop.example/s${i}.xml`) });
    const section = await screen.findByRole('region', { name: 'Website' });
    await within(section).findByLabelText('Sitemap URL 10');
    expect(within(section).queryByRole('button', { name: '+ Add sitemap' })).toBeNull();
  });

  it('says how the refresh works, shows the last crawl, and warns about pages with no last-modified date', async () => {
    renderPage(SITEMAP);
    const section = await screen.findByRole('region', { name: 'Website' });
    expect(within(section).getByText(/only pages whose sitemap entry has a newer last-modified date/i)).toBeTruthy();
    expect(await within(section).findByText(/120 pages listed: 3 added, 2 updated, 110 unchanged, 1 removed, 1 needs text, 1 failed/)).toBeTruthy();
    expect(within(section).getByText(/7 of the 120 listed pages have no last-modified date/)).toBeTruthy();
  });

  it('re-crawls the whole site on a click', async () => {
    const calls = renderPage(SITEMAP);
    const section = await screen.findByRole('region', { name: 'Website' });
    fireEvent.click(await within(section).findByRole('button', { name: 'Re-crawl whole site' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ url: '/api/v1/knowledge-bases/kb1/sitemap/crawl', method: 'POST', body: { full: true } });
  });

  it('marks a page that needs its text sent, links each page, and shows how to send the text', async () => {
    renderPage(SITEMAP, [page({ status: 'needs_content', error: 'Too little text found on this page.' })]);
    expect(await screen.findByText('Needs text')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'https://shop.example/size-guide' });
    expect(link.getAttribute('href')).toBe('https://shop.example/size-guide');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText('Too little text found on this page.')).toBeNull();
    expect(screen.getByText('Send this page’s text through the API; see below.')).toBeTruthy();
    const help = screen.getByRole('region', { name: 'Pages that need their text' });
    expect(within(help).getByText(/"sourceUrl": "https:\/\/shop.example\/size-guide"/)).toBeTruthy();
  });

  it('quotes a hostile page URL so the copied call sends it as data and never runs it', async () => {
    // A sitemap <loc> is stored as the site wrote it, so a page URL can carry shell syntax.
    const hostile = `https://shop.example/a'$(echo\${IFS}INJECTED)'"b`;
    renderPage(SITEMAP, [page({ status: 'needs_content', sourceUrl: hostile })]);
    const help = await screen.findByRole('region', { name: 'Pages that need their text' });
    const call = within(help).getByTestId('mono-block').querySelector('pre')!.textContent!;
    const dataLine = call.split('\n').find((l) => l.trimStart().startsWith('-d '))!;
    // Hand the -d argument to a real POSIX shell, exactly as a pasted command would be read.
    const printed = execFileSync('sh', ['-c', `printf '%s' ${dataLine.trimStart().slice(3)}`], { encoding: 'utf8' });
    expect(printed).not.toContain('aINJECTED');
    expect(JSON.parse(printed)).toEqual({ sourceUrl: hostile, text: '# Page title\n\nThe page text' });
  });
});

describe('the Website section on the free plan', () => {
  it('turns the daily refresh off, with the lock line and the unlock button', async () => {
    renderPage(null, [], makePlan('free'));
    const section = await screen.findByRole('region', { name: 'Website' });
    await waitFor(() => expect(within(section).getByRole('option', { name: 'Daily' }).hasAttribute('disabled')).toBe(true));
    expect((within(section).getByRole('option', { name: 'Weekly' }) as HTMLOptionElement).disabled).toBe(false);
    const notice = within(section).getByTestId('lock-notice');
    expect(notice.textContent).toContain('Daily refresh needs this knowledge base on your own embedding model.');
    expect(within(notice).getByRole('link', { name: 'End limited quota' }).getAttribute('href')).toBe('/gateway/connections');
    expect(within(section).getByText(/Free plan: 163 of 200 website pages left\./)).toBeTruthy();
  });

  it('keeps the daily refresh for a base on the team\'s own embedding model', async () => {
    renderPage(null, [], makePlan('own_key'), false);
    const section = await screen.findByRole('region', { name: 'Website' });
    await screen.findByLabelText('Refresh');
    await new Promise((r) => setTimeout(r, 20));
    expect((within(section).getByRole('option', { name: 'Daily' }) as HTMLOptionElement).disabled).toBe(false);
    expect(within(section).queryByTestId('lock-notice')).toBeNull();
  });

  it('locks the daily refresh for a base still on the free model, even with an own key', async () => {
    renderPage(null, [], makePlan('own_key'), true);
    const section = await screen.findByRole('region', { name: 'Website' });
    await waitFor(() => expect(within(section).getByRole('option', { name: 'Daily' }).hasAttribute('disabled')).toBe(true));
    expect(within(section).getByTestId('lock-notice')).toBeTruthy();
  });

  it('on the free plan, a base on the team\'s own model shows no page allowance and keeps daily refresh', async () => {
    renderPage(null, [], makePlan('free'), false);
    const section = await screen.findByRole('region', { name: 'Website' });
    await screen.findByLabelText('Refresh');
    await new Promise((r) => setTimeout(r, 20));
    expect((within(section).getByRole('option', { name: 'Daily' }) as HTMLOptionElement).disabled).toBe(false);
    expect(within(section).queryByText(/website pages left/)).toBeNull();
  });

  it('drops the crawl limit line once the base is on the team\'s own model', async () => {
    renderPage({ ...SITEMAP, refreshHours: 168, limitedBy: 'free_plan' }, [], makePlan('own_key'), false);
    const section = await screen.findByRole('region', { name: 'Website' });
    await screen.findByLabelText('Refresh');
    await new Promise((r) => setTimeout(r, 20));
    expect(within(section).queryByText(/pages used on the free embedding model/)).toBeNull();
  });

  it('says how many pages were indexed when the page limit cut a crawl short', async () => {
    renderPage({ ...SITEMAP, refreshHours: 168, limitedBy: 'free_plan' }, [], makePlan('free', { usage: { ...makePlan('free').usage, websitePages: 200 } }));
    const section = await screen.findByRole('region', { name: 'Website' });
    await waitFor(() =>
      expect(within(section).getByText('200 of 200 pages used on the free embedding model, shared by your knowledge bases on it. End limited quota moves them to your own key.')).toBeTruthy(),
    );
  });
});
