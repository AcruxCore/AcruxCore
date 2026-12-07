/**
 * The body half of a hand-built `fetch` response fake: `json()` and `text()` that agree.
 *
 * The gateway's adapters read a provider body as text and parse it themselves (a `SyntaxError`
 * from `res.json()` escaped the fallback chain as a 500, issue #896), so a fake whose `text()`
 * is missing or empty no longer stands in for a real `Response`. Spread it into the fake:
 * `{ ok: true, status: 200, ...jsonBody(CANNED) } as unknown as Response`.
 *
 * @param value - Any JSON-serializable value: the provider's response body.
 * @returns `json` resolving to `value` and `text` resolving to its JSON string.
 */
export function jsonBody(value: unknown): { json: () => Promise<unknown>; text: () => Promise<string> } {
  return { json: async () => value, text: async () => JSON.stringify(value) };
}
