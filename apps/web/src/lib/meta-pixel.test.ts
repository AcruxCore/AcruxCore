// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ADS_CONSENT_COOKIE,
  initMetaPixel,
  metaPixelEnabled,
  readAdsConsent,
  resetMetaPixelForTests,
  setAdsConsent,
  trackCompleteRegistration,
  trackPageView,
} from './meta-pixel';

const FBEVENTS_SRC = 'https://connect.facebook.net/en_US/fbevents.js';

/** The fbevents.js `<script>` element, if it has been injected. */
function pixelScript(): HTMLScriptElement | null {
  return document.querySelector(`script[src="${FBEVENTS_SRC}"]`);
}

/** Every call queued on the `fbq` stub so far, as plain arrays. */
function queued(): unknown[][] {
  const queue = (window.fbq as { queue?: IArguments[] } | undefined)?.queue ?? [];
  return queue.map((entry) => Array.from(entry));
}

function clearCookies(): void {
  for (const name of [ADS_CONSENT_COOKIE, 'acx_analytics_consent']) {
    document.cookie = `${name}=; path=/; max-age=0`;
  }
}

describe('meta pixel', () => {
  beforeEach(() => {
    vi.stubEnv('PROD', true);
    window.__ACRUXCORE_CONFIG__ = { metaPixelId: '1480260373531336' };
    resetMetaPixelForTests();
    clearCookies();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    pixelScript()?.remove();
    clearCookies();
    delete window.__ACRUXCORE_CONFIG__;
  });

  it('is off when the install set no pixel id, so self-hosted sites never load it', () => {
    window.__ACRUXCORE_CONFIG__ = { metaPixelId: '' };
    expect(metaPixelEnabled()).toBe(false);

    setAdsConsent('granted');

    expect(pixelScript()).toBeNull();
    expect(window.fbq).toBeUndefined();
  });

  it('is off under the dev server even with an id', () => {
    vi.stubEnv('PROD', false);
    expect(metaPixelEnabled()).toBe(false);
  });

  it('loads nothing at bootstrap until the visitor has accepted', () => {
    initMetaPixel();

    expect(pixelScript()).toBeNull();
    expect(window.fbq).toBeUndefined();
  });

  it('does not count an analytics-only acceptance from before ads were mentioned', () => {
    document.cookie = 'acx_analytics_consent=granted; path=/';

    initMetaPixel();

    expect(readAdsConsent()).toBeNull();
    expect(window.fbq).toBeUndefined();
  });

  it('loads at bootstrap when an earlier visit already accepted', () => {
    document.cookie = `${ADS_CONSENT_COOKIE}=granted; path=/`;

    initMetaPixel();

    expect(pixelScript()).not.toBeNull();
    expect(queued()[0]).toEqual(['init', '1480260373531336']);
  });

  it('loads on accept and counts the page the visitor is on', () => {
    window.history.replaceState(null, '', '/website-assistant');

    setAdsConsent('granted');

    expect(readAdsConsent()).toBe('granted');
    expect(pixelScript()).not.toBeNull();
    expect(queued()).toEqual([
      ['init', '1480260373531336'],
      ['track', 'PageView'],
      ['track', 'ViewContent', { content_name: 'website-assistant' }],
    ]);
  });

  it('counts each page once, so a double-run effect sends no duplicate PageView', () => {
    window.history.replaceState(null, '', '/');
    setAdsConsent('granted');

    trackPageView('/');
    trackPageView('/pricing');
    trackPageView('/pricing');

    expect(queued().filter((c) => c[1] === 'PageView')).toHaveLength(2);
  });

  it('sends nothing for events before consent', () => {
    trackPageView('/pricing');
    trackCompleteRegistration('email');

    expect(window.fbq).toBeUndefined();
  });

  it('sends CompleteRegistration with the sign-up method once loaded', () => {
    setAdsConsent('granted');

    trackCompleteRegistration('google');

    expect(queued()).toContainEqual(['track', 'CompleteRegistration', { method: 'google' }]);
  });

  it('revokes consent on the loaded pixel when the visitor later declines', () => {
    setAdsConsent('granted');

    setAdsConsent('denied');

    expect(readAdsConsent()).toBe('denied');
    expect(queued()).toContainEqual(['consent', 'revoke']);
  });
});
