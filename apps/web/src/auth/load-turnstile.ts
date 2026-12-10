/** Cloudflare's Turnstile script, in explicit-render mode so React decides where and when. */
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

/** The subset of Cloudflare's `window.turnstile` API the sign-up pages use. */
export interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      theme?: 'auto' | 'light' | 'dark';
      size?: 'normal' | 'flexible' | 'compact';
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

/**
 * Loads Cloudflare's Turnstile script once per page and resolves with its API.
 *
 * Fetched only on the pages that render a challenge, and only when the server
 * reports a site key, so a deployment without Turnstile never contacts Cloudflare.
 * A failed load clears the cache, so the next mount retries instead of waiting on
 * a promise that already rejected.
 *
 * @returns Cloudflare's `window.turnstile`.
 * @throws {Error} Via the promise, when the script cannot be loaded (blocked by an
 *   extension, offline).
 */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not initialise.'));
    script.onerror = () => reject(new Error('Could not load the security check.'));
    document.head.appendChild(script);
  }).catch((err: unknown) => {
    loading = null;
    throw err;
  });
  return loading;
}
