// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/ui';
import type { Agent, AgentEmbed } from '@/api';
import { AgentEmbedTab } from './AgentEmbedTab';

const role = vi.hoisted(() => ({ canManageTeam: false, canWrite: true }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => role }));

/** A response object shaped exactly the way `api()` reads it — no real fetch involved. */
function fakeResponse(body: unknown, status = 200): Response {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) } as unknown as Response;
}

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client: qc }, createElement(ToastProvider, null, children));
}

const EMBED: AgentEmbed = {
  publicId: 'emb_abc',
  enabled: true,
  allowedDomains: ['example.com'],
  title: '',
  greeting: '',
  color: '#4f46e5',
  messagesPerHour: 20,
  dailyBudgetUsd: 5,
  spentTodayUsd: 0,
  keyActive: true,
};

async function show(embed: AgentEmbed) {
  vi.stubGlobal('fetch', vi.fn(async () => fakeResponse(embed)));
  render(createElement(AgentEmbedTab, { agent: { id: 'agent-1', name: 'Help desk' } as Agent }), { wrapper });
  return (await screen.findByLabelText('Daily spend cap (USD)')) as HTMLInputElement;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// The API refuses an editor's save that creates the widget's key or changes its cap (owner/admin
// actions, like the key and budget pages), so the form says so before the editor tries.
describe('AgentEmbedTab for an editor', () => {
  it('locks the daily cap and says who can change it', async () => {
    role.canManageTeam = false;
    const cap = await show(EMBED);
    expect(cap.disabled).toBe(true);
    expect(screen.getByText(/Only an owner or admin can change the cap/)).toBeTruthy();
  });

  it('says an owner or admin must turn the key on when it is not active', async () => {
    role.canManageTeam = false;
    await show({ ...EMBED, publicId: null, keyActive: false });
    expect(screen.getByText(/An owner or admin must save these settings first/)).toBeTruthy();
  });

  it('leaves the cap open to an owner or admin', async () => {
    role.canManageTeam = true;
    const cap = await show({ ...EMBED, keyActive: false });
    expect(cap.disabled).toBe(false);
    expect(screen.queryByText(/An owner or admin must save these settings first/)).toBeNull();
  });
});
