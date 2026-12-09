// @vitest-environment jsdom
import { createElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthContext';
import { AuthCallbackPage } from './AuthCallbackPage';
import { ADS_CONSENT_COOKIE, resetMetaPixelForTests, setAdsConsent } from '@/lib/meta-pixel';

vi.mock('./authClient', () => ({ authClient: { signOut: async () => ({ data: null, error: null }) } }));

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

/** Pixel calls named `CompleteRegistration`, as plain arrays. */
function registrations(): unknown[][] {
  const queue = (window.fbq as { queue?: IArguments[] } | undefined)?.queue ?? [];
  return queue.map((entry) => Array.from(entry)).filter((c) => c[1] === 'CompleteRegistration');
}

/** Lands on the OAuth callback URL as a signed-in user, then waits for the redirect to `/home`. */
async function landOn(url: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(
        MemoryRouter,
        { initialEntries: [url] },
        createElement(
          AuthProvider,
          null,
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/auth/callback', element: createElement(AuthCallbackPage) }),
            createElement(Route, { path: '/home', element: createElement('p', null, 'home') }),
          ),
        ),
      ),
    ),
  );
  await waitFor(() => expect(view.getByText('home')).toBeTruthy());
}

describe('AuthCallbackPage sign-up count', () => {
  beforeEach(() => {
    vi.stubEnv('PROD', true);
    window.__ACRUXCORE_CONFIG__ = { metaPixelId: '1480260373531336' };
    resetMetaPixelForTests();
    setAdsConsent('granted');
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/api/v1/auth/me')) return json({ user: { id: 'u1', email: 'e@x.com' }, team: { id: 't1', name: 'T' }, role: 'owner' });
      return json({});
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.cookie = `${ADS_CONSENT_COOKIE}=; path=/; max-age=0`;
    delete window.__ACRUXCORE_CONFIG__;
  });

  it('counts one Google sign-up when Better Auth marks the account as new', async () => {
    await landOn('/auth/callback?next=%2Fhome&new=1');

    expect(registrations()).toEqual([['track', 'CompleteRegistration', { method: 'google' }]]);
  });

  it('counts nothing for a returning user signing in with Google', async () => {
    await landOn('/auth/callback?next=%2Fhome');

    expect(registrations()).toEqual([]);
  });
});
