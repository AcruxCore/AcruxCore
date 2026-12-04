// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import type { Agent, AgentLead } from '@/api';
import { AgentLeadsTab } from './AgentLeadsTab';

const role = vi.hoisted(() => ({ canManageTeam: false, canWrite: true }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => role }));

function fakeResponse(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(
    MemoryRouter,
    null,
    createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, children)),
  );
}

const AGENT = {
  id: 'agent-1',
  name: 'Help desk',
  leadCapture: true,
  leadSettings: { contact: 'either', fields: [{ key: 'company', label: 'Company', hint: 'Company name', required: false }] },
} as unknown as Agent;

const LEAD: AgentLead = {
  id: 'lead-1',
  email: 'ali@acme.io',
  phone: '03001234567',
  name: 'Ali',
  topic: 'Wants a demo next week',
  handoff: true,
  details: { company: 'Acme', budget: 'about $500 a month' },
  status: 'new',
  source: 'website',
  conversationId: 'conv-1',
  runId: 'run-1',
  traceId: 'trace-1',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AgentLeadsTab', () => {
  it('shows a column per current field, the handover badge, links, and removed fields when a row opens', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse({ data: [LEAD], nextCursor: null, newCount: 1 })));
    render(createElement(AgentLeadsTab, { agent: AGENT }), { wrapper });

    const table = await screen.findByTestId('agent-leads');
    expect(within(table).getByText('Company')).toBeTruthy();
    expect(within(table).getByText('Acme')).toBeTruthy();
    expect(within(table).getByText('Wants a person')).toBeTruthy();
    expect(within(table).getByText('Website')).toBeTruthy(); // under the Saved time
    expect(within(table).getByText('Conversation').getAttribute('href')).toBe('/agents/agent-1/chat?conversation=conv-1');
    expect(within(table).queryByText('about $500 a month')).toBeNull();

    fireEvent.click(within(table).getByText('Wants a demo next week'));
    const details = screen.getByTestId('lead-details');
    expect(within(details).getByText('budget')).toBeTruthy();
    expect(within(details).getByText('about $500 a month')).toBeTruthy();
  });

  it('tells the team to turn the switch on when lead capture is off and there are no leads', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse({ data: [], nextCursor: null, newCount: 0 })));
    render(createElement(AgentLeadsTab, { agent: { ...AGENT, leadCapture: false } }), { wrapper });
    expect(await screen.findByText(/Turn on Collect leads in the Settings tab/)).toBeTruthy();
  });

  it('loads older leads with Load more, passing the next cursor', async () => {
    const OLDER = { ...LEAD, id: 'lead-0', email: 'old@acme.io', topic: 'An older lead' };
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('cursor=c1')
        ? fakeResponse({ data: [OLDER], nextCursor: null, newCount: 2 })
        : fakeResponse({ data: [LEAD], nextCursor: 'c1', newCount: 2 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(createElement(AgentLeadsTab, { agent: AGENT }), { wrapper });

    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('An older lead')).toBeTruthy();
    expect(screen.getByText('Wants a demo next week')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('shows a dash, not a built-in, for a missing value of a field keyed "constructor"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse({ data: [{ ...LEAD, details: {} }], nextCursor: null, newCount: 1 })));
    const agent = { ...AGENT, leadSettings: { contact: 'email', fields: [{ key: 'constructor', label: 'Builder', hint: 'h', required: false }] } } as unknown as Agent;
    render(createElement(AgentLeadsTab, { agent }), { wrapper });
    const table = await screen.findByTestId('agent-leads');
    expect(within(table).queryAllByText('—')).toHaveLength(1);
  });
});
