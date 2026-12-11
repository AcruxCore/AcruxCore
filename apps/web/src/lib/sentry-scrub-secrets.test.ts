// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import * as Sentry from '@sentry/react';
import type { Envelope, Transport } from '@sentry/core';
import { SENTRY_PRIVACY_HOOKS } from './sentry-scrub-secrets';

const RESET_TOKEN = 'rsTok3nAbCdEfGh1JkLmNoPq';
const INVITE_TOKEN = 'inv1teTokenXyZ987654321';

/**
 * A real Sentry browser client with the production privacy hooks, made current so that
 * `Sentry.addBreadcrumb` and `Sentry.captureException` go through it. Its transport records every
 * envelope instead of posting it, so a test can read exactly what would leave the browser.
 */
function makeClient(): { client: Sentry.BrowserClient; sent: Envelope[] } {
  const sent: Envelope[] = [];
  const transport = (): Transport => ({
    send: async (envelope) => {
      sent.push(envelope);
      return {};
    },
    flush: async () => true,
  });
  const client = new Sentry.BrowserClient({
    dsn: 'https://public@o0.ingest.sentry.io/0',
    transport,
    stackParser: Sentry.defaultStackParser,
    integrations: [Sentry.httpContextIntegration()],
    ...SENTRY_PRIVACY_HOOKS,
  });
  Sentry.getCurrentScope().clear();
  Sentry.setCurrentClient(client);
  client.init();
  return { client, sent };
}

/** Everything the client sent, as one string, so a secret anywhere in it is found. */
async function sentText(client: Sentry.BrowserClient, sent: Envelope[]): Promise<string> {
  await client.flush(1000);
  return JSON.stringify(sent);
}

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('sentry privacy hooks', () => {
  it('keeps a password-reset token in the page URL out of an error event', async () => {
    window.history.replaceState(null, '', `/reset-password/update?token=${RESET_TOKEN}`);
    const { client, sent } = makeClient();

    Sentry.captureException(new Error('boom'));
    const text = await sentText(client, sent);

    expect(text).toContain('/reset-password/update');
    expect(text).not.toContain(RESET_TOKEN);
  });

  it('keeps the token out of breadcrumbs, including a URL-encoded copy inside another URL', async () => {
    window.history.replaceState(null, '', `/reset-password/update?token=${RESET_TOKEN}`);
    const { client, sent } = makeClient();

    // A navigation breadcrumb, and a fetch to an analytics endpoint that carries the page URL
    // URL-encoded in its own query string (as GA4's `dl=` parameter does).
    Sentry.addBreadcrumb({
      category: 'navigation',
      data: { from: '/login', to: `/reset-password/update?token=${RESET_TOKEN}` },
    });
    const pageUrl = encodeURIComponent(`https://acruxcore.com/reset-password/update?token=${RESET_TOKEN}&x=1`);
    Sentry.addBreadcrumb({
      category: 'fetch',
      type: 'http',
      data: { method: 'POST', url: `https://region1.google-analytics.com/g/collect?v=2&dl=${pageUrl}`, status_code: 204 },
    });
    Sentry.captureException(new Error('boom'));
    const text = await sentText(client, sent);

    expect(text).toContain('google-analytics.com/g/collect');
    expect(text).not.toContain(RESET_TOKEN);
  });

  it('keeps an invite token in the URL path out of an error event', async () => {
    window.history.replaceState(null, '', `/invite/${INVITE_TOKEN}`);
    const { client, sent } = makeClient();

    Sentry.captureException(new Error('boom'));
    const text = await sentText(client, sent);

    expect(text).toContain('/invite/');
    expect(text).not.toContain(INVITE_TOKEN);
  });

  it('leaves URLs without secrets unchanged', async () => {
    window.history.replaceState(null, '', '/tools/abc?tab=audit');
    const { client, sent } = makeClient();

    Sentry.captureException(new Error('boom'));
    const text = await sentText(client, sent);

    expect(text).toContain('/tools/abc?tab=audit');
  });
});
