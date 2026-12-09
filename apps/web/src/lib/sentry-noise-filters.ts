/**
 * Errors Sentry must drop before they are sent, because they are thrown by code we do not ship.
 *
 * "Java object is gone" is Android WebView's error when page script calls a `@JavascriptInterface`
 * bridge the host app has already removed. Our pages never call an Android bridge, so it always
 * comes from an app's in-app browser (Facebook and Instagram inject one), usually as the user
 * navigates away. Matched as a substring of the event's message.
 */
export const SENTRY_IGNORE_ERRORS: Array<string | RegExp> = ['Java object is gone'];

/**
 * Script URLs whose errors are never ours. Sentry matches these against the frame that threw.
 *
 * `iabjs://` is the scheme Meta's in-app browser (Facebook, Instagram) uses for the scripts it
 * injects into every page, such as `iabjs://navigation_performance_logger_android`. Ad clicks
 * land visitors in that browser, so its errors show up under our pages.
 */
export const SENTRY_DENY_URLS: Array<string | RegExp> = [/^iabjs:\/\//];
