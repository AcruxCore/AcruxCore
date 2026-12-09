// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import * as Sentry from '@sentry/react';
import type { Envelope, ErrorEvent, Transport } from '@sentry/core';
import { SENTRY_DENY_URLS, SENTRY_IGNORE_ERRORS } from './sentry-noise-filters';

/**
 * A real Sentry browser client, configured with the production filters, whose transport records
 * every envelope instead of posting it. Lets a test ask "would this event reach Sentry?".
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
    integrations: [Sentry.eventFiltersIntegration()],
    ignoreErrors: SENTRY_IGNORE_ERRORS,
    denyUrls: SENTRY_DENY_URLS,
  });
  client.init();
  return { client, sent };
}

/** One stack frame, in the shape Sentry's ingest stored it. */
function frame(filename: string, fn?: string): { filename: string; abs_path: string; function?: string } {
  return { filename, abs_path: filename, function: fn };
}

/**
 * Event efa372d0 of Sentry issue WEB-A, as ingested on 2026-12-09: Instagram 457's in-app
 * browser on Android 16, landing on /website-assistant from a Meta ad. The only acruxcore.com
 * frame is Sentry's own addEventListener wrapper; the throw is in Meta's injected script.
 */
const META_IN_APP_BROWSER_EVENT: ErrorEvent = {
  type: undefined,
  level: 'error',
  exception: {
    values: [
      {
        type: 'Error',
        value: 'Error invoking postMessage: Java object is gone',
        mechanism: { type: 'auto.browser.browserapierrors.addEventListener', handled: false },
        stacktrace: {
          frames: [
            frame('https://acruxcore.com/assets/index-D5hOO6v6.js', 's'),
            frame('iabjs://navigation_performance_logger_android'),
            frame('iabjs://navigation_performance_logger_android', 'sendJsBlockingTimeMessage'),
            frame('iabjs://navigation_performance_logger_android', 'sendDataToNative'),
          ],
        },
      },
    ],
  },
};

async function sentCount(event: ErrorEvent): Promise<number> {
  const { client, sent } = makeClient();
  client.captureEvent(structuredClone(event));
  await client.flush(1000);
  return sent.length;
}

describe('sentry noise filters', () => {
  it('drops the Meta in-app browser "Java object is gone" error from issue WEB-A', async () => {
    expect(await sentCount(META_IN_APP_BROWSER_EVENT)).toBe(0);
  });

  it('drops any other error thrown inside a Meta in-app browser script', async () => {
    const event = structuredClone(META_IN_APP_BROWSER_EVENT);
    event.exception!.values![0]!.value = 'Cannot read properties of undefined';
    expect(await sentCount(event)).toBe(0);
  });

  it('still sends an error thrown in our own bundle', async () => {
    const event = structuredClone(META_IN_APP_BROWSER_EVENT);
    const value = event.exception!.values![0]!;
    value.value = 'Cannot read properties of undefined';
    value.stacktrace!.frames = [frame('https://acruxcore.com/assets/index-D5hOO6v6.js', 'render')];
    expect(await sentCount(event)).toBe(1);
  });
});
