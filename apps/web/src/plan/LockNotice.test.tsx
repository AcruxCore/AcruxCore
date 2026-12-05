// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/api';
import { AnswerLimitBanner } from './AnswerLimitBanner';
import { FreeModelsPausedBanner } from './FreeModelsPausedBanner';
import { LockNotice } from './LockNotice';
import { makePlan } from './test-plan';

const router = { future: { v7_startTransition: true, v7_relativeSplatPath: true } } as const;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('LockNotice', () => {
  it('says what is locked and why, next to the unlock button', () => {
    render(
      <MemoryRouter {...router}>
        <LockNotice reason="Connect your own provider key to use this." />
      </MemoryRouter>,
    );
    const notice = screen.getByTestId('lock-notice');
    expect(notice.textContent).toContain('Connect your own provider key to use this.');
    expect(screen.getByRole('link', { name: 'Unlock with your own key' }).getAttribute('href')).toBe('/gateway/connections');
  });
});

describe('FreeModelsPausedBanner', () => {
  it('appears once any request returns FREE_MODELS_PAUSED, with the words from the spec', async () => {
    render(
      <MemoryRouter {...router}>
        <FreeModelsPausedBanner />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('free-models-paused')).toBeNull();

    const body = (code: string) => JSON.stringify({ error: { code, message: 'x' } });
    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 503, ok: false, text: async () => body('FREE_MODELS_UNAVAILABLE') }) as unknown as Response));
    await act(async () => {
      await api('/agents/a1/runs', { method: 'POST' }).catch(() => undefined);
    });
    expect(screen.queryByTestId('free-models-paused')).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 503, ok: false, text: async () => body('FREE_MODELS_PAUSED') }) as unknown as Response));
    await act(async () => {
      await api('/agents/a1/runs', { method: 'POST' }).catch(() => undefined);
    });
    const banner = screen.getByTestId('free-models-paused');
    expect(banner.textContent).toContain('Free models are paused for a short time; connecting your own key works now.');
    expect(screen.getByRole('link', { name: 'Unlock with your own key' })).toBeTruthy();
  });
});

describe('AnswerLimitBanner', () => {
  const at = (answers: number, over: Parameters<typeof makePlan>[1] = {}) =>
    ({ ...makePlan('free', over), usage: { ...makePlan('free').usage, answersThisMonth: answers } });

  it('shows at the limit on the free plan, with the limit from the server', () => {
    render(
      <MemoryRouter {...router}>
        <AnswerLimitBanner plan={at(100)} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('answer-limit-banner').textContent).toContain('Free plan: 100 answers a month, all used.');
  });

  it('uses the singular for a limit of one answer', () => {
    const one = { ...at(1), limits: { ...makePlan('free').limits!, answersPerMonth: 1 } };
    render(
      <MemoryRouter {...router}>
        <AnswerLimitBanner plan={one} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('answer-limit-banner').textContent).toContain('Free plan: 1 answer a month, all used.');
  });

  it('tells an own-key team to move its assistants, not to unlock', () => {
    const own = (n: number) => ({ ...at(100, { agentsOnFreeModel: n }), plan: 'own_key' as const });
    const { unmount } = render(
      <MemoryRouter {...router}>
        <AnswerLimitBanner plan={own(2)} />
      </MemoryRouter>,
    );
    const banner = screen.getByTestId('answer-limit-banner');
    expect(banner.textContent).toContain(
      'Free plan: 100 answers a month, all used. 2 assistants still answer on the free model. Move them to a model on your key to have them answer.',
    );
    expect(banner.textContent).not.toContain('connect your own key');
    expect(screen.getByRole('button', { name: 'Move my assistants' })).toBeTruthy();
    expect(screen.getByTestId('unlock-button').getAttribute('href')).toBe('/gateway/connections');
    unmount();
    render(
      <MemoryRouter {...router}>
        <AnswerLimitBanner plan={own(1)} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('answer-limit-banner').textContent).toContain('1 assistant still answers on the free model. Move it to a model on your key to have it answer.');
  });

  it('keeps the unlock wording for a free-plan team', () => {
    render(
      <MemoryRouter {...router}>
        <AnswerLimitBanner plan={at(100)} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('answer-limit-banner').textContent).toContain('To have them answer now, connect your own key');
    expect(screen.getByRole('button', { name: 'Unlock with your own key' })).toBeTruthy();
  });

  it('stays away below the limit, and on an own key with no agent left on the free model', () => {
    const { container } = render(
      <MemoryRouter {...router}>
        <AnswerLimitBanner plan={at(99)} />
        <AnswerLimitBanner plan={{ ...at(100), plan: 'own_key' }} />
      </MemoryRouter>,
    );
    expect(container.innerHTML).toBe('');
  });
});
