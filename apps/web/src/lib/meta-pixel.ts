import { buildConsentCookie, parseConsentCookie, type ConsentValue } from './analytics';
import { readRuntimeConfig } from './runtime-config';

/**
 * Name of the first-party cookie that records the visitor's consent to
 * advertising measurement (the Meta Pixel).
 *
 * It is separate from the analytics cookie on purpose: visitors who accepted
 * the older banner agreed to Google Analytics only, so their "granted" must not
 * be read as consent to ad measurement. The banner asks them once more.
 */
export const ADS_CONSENT_COOKIE = 'acx_ads_consent';

const FBEVENTS_SRC = 'https://connect.facebook.net/en_US/fbevents.js';

/** The marketing page whose visit counts as `ViewContent` for the ads. */
const VIEW_CONTENT_PATH = '/website-assistant';

/** Meta's `fbq` command function, with the queue its stub keeps until fbevents.js loads. */
interface Fbq {
  (...args: unknown[]): void;
  callMethod?: (...args: unknown[]) => void;
  queue: IArguments[];
  push: Fbq;
  loaded: boolean;
  version: string;
}

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

let loaded = false;
let lastTrackedPath: string | null = null;

/**
 * Whether this install measures ads at all.
 *
 * @returns `true` only in a production build whose container set
 *   `META_PIXEL_ID`; `false` under the dev server and on every self-hosted
 *   install that left it empty.
 */
export function metaPixelEnabled(): boolean {
  return import.meta.env.PROD && readRuntimeConfig().metaPixelId !== '';
}

/**
 * Reads the visitor's stored advertising consent.
 *
 * @returns `'granted'` or `'denied'`, or `null` when the visitor has not
 *   answered the banner since it started mentioning ads.
 */
export function readAdsConsent(): ConsentValue | null {
  return parseConsentCookie(document.cookie, ADS_CONSENT_COOKIE);
}

/**
 * Stores the visitor's advertising consent and applies it to the pixel:
 * `'granted'` loads it (and counts the current page), `'denied'` revokes
 * consent on a pixel that already loaded in this tab.
 *
 * @param value - The visitor's choice from the cookie banner.
 */
export function setAdsConsent(value: ConsentValue): void {
  document.cookie = buildConsentCookie(
    value,
    window.location.hostname,
    window.location.protocol === 'https:',
    ADS_CONSENT_COOKIE,
  );
  if (value === 'granted') {
    loadPixel();
  } else if (loaded && window.fbq) {
    window.fbq('consent', 'revoke');
  }
}

/**
 * Loads the pixel at app bootstrap when an earlier visit already granted
 * advertising consent. Does nothing otherwise: no script, no `fbq`, no request
 * to Meta until the visitor accepts.
 */
export function initMetaPixel(): void {
  if (readAdsConsent() === 'granted') loadPixel();
}

/**
 * Counts a page view, plus `ViewContent` on the website-assistant page.
 *
 * Each path is counted once in a row, so React's double-run effects in
 * StrictMode and a consent grant on the current page do not send duplicates.
 *
 * @param pathname - `location.pathname` of the page now shown.
 */
export function trackPageView(pathname: string): void {
  if (!loaded || !window.fbq || pathname === lastTrackedPath) return;
  lastTrackedPath = pathname;
  window.fbq('track', 'PageView');
  if (pathname === VIEW_CONTENT_PATH) {
    window.fbq('track', 'ViewContent', { content_name: 'website-assistant' });
  }
}

/**
 * Tells Meta a new account was created, so ads can be judged (and later
 * optimised) by sign-ups. A no-op without consent.
 *
 * @param method - How the account was created.
 */
export function trackCompleteRegistration(method: 'email' | 'google'): void {
  if (!loaded || !window.fbq) return;
  window.fbq('track', 'CompleteRegistration', { method });
}

/** Clears module state between unit tests; never called by the app. */
export function resetMetaPixelForTests(): void {
  loaded = false;
  lastTrackedPath = null;
  delete window.fbq;
  delete window._fbq;
}

/**
 * Installs Meta's `fbq` stub, initialises the pixel, injects fbevents.js and
 * counts the current page. Idempotent, and a no-op when the install has no
 * pixel id.
 *
 * The stub mirrors Meta's own snippet: until fbevents.js arrives, calls are
 * queued as real `arguments` objects, which is the shape the script replays.
 */
function loadPixel(): void {
  if (loaded || !metaPixelEnabled()) return;
  const stub = function (this: unknown) {
    // eslint-disable-next-line prefer-rest-params -- Meta's script replays real `arguments` objects
    const args = arguments;
    if (stub.callMethod) stub.callMethod(...Array.from(args));
    else stub.queue.push(args);
  } as unknown as Fbq;
  stub.queue = [];
  stub.push = stub;
  stub.loaded = true;
  stub.version = '2.0';
  window.fbq = stub;
  if (!window._fbq) window._fbq = stub;

  stub('init', readRuntimeConfig().metaPixelId);

  const script = document.createElement('script');
  script.async = true;
  script.src = FBEVENTS_SRC;
  document.head.appendChild(script);

  loaded = true;
  trackPageView(window.location.pathname);
}
