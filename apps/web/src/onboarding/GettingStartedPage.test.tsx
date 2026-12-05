// @vitest-environment jsdom
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import { AuthProvider } from '@/auth/AuthContext';
import { GettingStartedPage } from './GettingStartedPage';
import { makePlan } from '@/plan/test-plan';
import type { PlanStatus } from '@/api';

function res(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

// GET /gateway/models lists the newest first, whatever its kind.
const MODELS = [
  { id: 'm2', publicName: 'text-embedding-3-small', kind: 'embedding', fallbacks: [] },
  { id: 'm1', publicName: 'support-model', kind: 'chat', fallbacks: [] },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const FRESH = { credential: false, model: false, apiKey: false, firstRequest: false };

/** Renders the page for a new team on a server with free models. */
function renderFresh(role: string, plan: PlanStatus = makePlan('free')) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role });
      if (url === '/api/v1/onboarding') return res(FRESH);
      if (url === '/api/v1/gateway/models') return res([]);
      if (url === '/api/v1/gateway/connections') return res([]);
      if (url.startsWith('/api/v1/tools')) return res({ data: [], total: 0 });
      if (url === '/api/v1/agents') return res({ data: [] });
      if (url === '/api/v1/plan') return res(plan);
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/getting-started']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/getting-started" element={<GettingStartedPage />} />
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('GettingStartedPage: the two-choice start', () => {
  it('starts an owner of a new team on "Add an AI assistant to my website", listed first', async () => {
    renderFresh('owner');
    const website = await screen.findByTestId('setup-goal-website');
    await waitFor(() => expect(website.getAttribute('aria-checked')).toBe('true'));
    const radios = screen.getAllByRole('radio');
    expect(radios[0]).toBe(website);
    expect(radios[1]!.textContent).toContain("I'm a developer");
    expect(screen.getByTestId('website-start').querySelector('a')?.getAttribute('href')).toBe('/setup/website');
    expect(screen.getByTestId('website-start').textContent).toContain('no API key');
    expect(screen.queryByTestId('onboarding-progress')).toBeNull();

    fireEvent.click(screen.getByTestId('setup-goal-developer'));
    expect(await screen.findByTestId('onboarding-progress')).toBeTruthy();
    expect(screen.getByTestId('setup-path-gateway').getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByTestId('website-start')).toBeNull();
  });

  it('shows an editor the developer path, with one line asking an owner or admin', async () => {
    renderFresh('editor');
    expect((await screen.findByTestId('website-ask-admin')).textContent).toBe('Ask a team owner or admin to add the assistant to your website.');
    expect(screen.queryByTestId('setup-goal-website')).toBeNull();
    expect(await screen.findByTestId('onboarding-progress')).toBeTruthy();
  });
});

describe('GettingStartedPage', () => {
  it('puts a chat model in the first-request snippet, even when an embedding model is newer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'owner' });
        if (url === '/api/v1/onboarding') return res({ credential: true, model: true, apiKey: true, firstRequest: false });
        if (url === '/api/v1/gateway/models') return res(MODELS);
        if (url === '/api/v1/gateway/connections') return res([]);
        if (url.startsWith('/api/v1/tools')) return res({ data: [], total: 0 });
        if (url === '/api/v1/agents') return res({ data: [] });
        if (url === '/api/v1/plan') return res({ plan: 'none', limits: null, usage: {}, ownConnection: null, agentsOnFreeModel: 0, baseLimits: {} });
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/getting-started']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <ToastProvider>
            <AuthProvider>
              <Routes>
                <Route path="/getting-started" element={<GettingStartedPage />} />
              </Routes>
            </AuthProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const snippet = await screen.findByText(/chat\/completions/, { selector: 'pre, code, pre *' });
    const text = snippet.closest('pre')?.textContent ?? snippet.textContent ?? '';
    expect(text).toContain('"model": "support-model"');
    expect(text).not.toContain('text-embedding-3-small');
  });

  it.each(['owner', 'editor'])('on a server with no free models, an %s sees today\'s checklist and no website choice', async (role) => {
    renderFresh(role, makePlan('none'));
    expect((await screen.findByTestId('onboarding-progress')).textContent).toBe('0 of 4 done');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('setup-goal-website')).toBeNull();
    expect(screen.queryByTestId('website-ask-admin')).toBeNull();
    expect(screen.queryByTestId('website-start')).toBeNull();
    expect(screen.getByTestId('setup-path-gateway').getAttribute('aria-checked')).toBe('true');
  });
});

/** Renders the page on the developer path with the given models, and a plan that may be slow. */
function renderDeveloper(models: unknown[], plan: Promise<Response> | Response, onboarding = { credential: true, model: true, apiKey: true, firstRequest: false }) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/v1/auth/me') return res({ user: { id: 'u', email: 'a@b.c', displayName: 'A' }, team: { id: 't', name: 'T' }, role: 'owner' });
      if (url === '/api/v1/onboarding') return res(onboarding);
      if (url === '/api/v1/gateway/models') return res(models);
      if (url === '/api/v1/gateway/connections') return res([]);
      if (url.startsWith('/api/v1/tools')) return res({ data: [], total: 0 });
      if (url === '/api/v1/agents') return res({ data: [] });
      if (url === '/api/v1/plan') return plan;
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/getting-started']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/getting-started" element={<GettingStartedPage />} />
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const FREE_CHAT = { id: 'mf', publicName: 'free-chat', upstreamModel: 'deepseek/deepseek-v4-flash', kind: 'chat', managed: true, fallbacks: [] };

describe('GettingStartedPage: the developer snippet never names a managed model', () => {
  it('uses the first model on the team\'s own key, though a managed model is newer', async () => {
    renderDeveloper([FREE_CHAT, ...MODELS], res(makePlan('none')));
    const pre = await screen.findByTestId('onboarding-snippet');
    expect(pre.textContent).toContain('"model": "support-model"');
    expect(pre.textContent).not.toContain('free-chat');
    expect(screen.queryByTestId('own-key-note')).toBeNull();
  });

  it('shows a placeholder and a line linking to Credentials when only managed models exist', async () => {
    renderDeveloper([FREE_CHAT], res(makePlan('free')));
    fireEvent.click(await screen.findByTestId('setup-goal-developer'));
    const pre = await screen.findByTestId('onboarding-snippet');
    expect(pre.textContent).toContain('"model": "your-model-name"');
    expect(pre.textContent).not.toContain('free-chat');
    const note = screen.getByTestId('own-key-note');
    expect(note.textContent).toContain('Calling models from code needs your own provider key.');
    expect(note.querySelector('a')?.getAttribute('href')).toBe('/gateway/connections');
  });
});

describe('GettingStartedPage: while the plan loads', () => {
  it('shows a spinner, then the website start, and never the developer path first', async () => {
    let answer: (r: Response) => void = () => {};
    renderDeveloper([], new Promise<Response>((r) => { answer = r; }), FRESH);
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByTestId('onboarding-progress')).toBeNull();
    expect(screen.queryByTestId('setup-path-gateway')).toBeNull();
    expect(screen.queryByTestId('website-start')).toBeNull();
    answer(res(makePlan('free')));
    expect(await screen.findByTestId('website-start')).toBeTruthy();
    expect(screen.queryByTestId('onboarding-progress')).toBeNull();
  });
});

describe('GettingStartedPage: the website start', () => {
  it('stores the website path before leaving for the setup screen', async () => {
    renderFresh('owner');
    const start = await screen.findByTestId('website-start');
    expect(localStorage.getItem('acx.setupPath.t')).toBeNull();
    fireEvent.click(start.querySelector('a')!);
    expect(localStorage.getItem('acx.setupPath.t')).toBe('website');
  });
});
