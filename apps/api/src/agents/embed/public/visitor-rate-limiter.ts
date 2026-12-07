/**
 * Visitor messages allowed per IP per embed per hour while a conversation is `waiting` or
 * `human`. Fixed, and counted apart from the agent's `messages_per_hour`: a chat with a person
 * easily passes the agent limit, and these messages call no model.
 */
export const LIVE_MESSAGES_PER_HOUR = 120;

/** The sliding window the per-visitor message limit counts over (one hour). */
const WINDOW_MS = 3_600_000;

/** Message timestamps per `<embed id>:<client ip>`, oldest first. */
const windows = new Map<string, number[]>();
let lastSweepAt = 0;

/**
 * Counts one widget message against a key's hourly limit.
 *
 * Process-local, like the gateway's RPM limiter: several API instances each keep their own
 * window, so the real ceiling is the limit times the instance count. Moving both limiters to
 * Redis is open question Q3. The daily spend cap is the hard bound either way.
 *
 * @param key - `<embed id>:<client ip>`, or `<embed id>:live:<client ip>` for live chat messages.
 * @param max - Messages allowed in the trailing hour (at least 1).
 * @param now - Current time in ms; tests pass a fixed value.
 * @returns `ok: true` and the message is recorded, or `ok: false` with the seconds until the
 *   oldest counted message leaves the window (at least 1). A refused message is not recorded.
 */
export function checkVisitorLimit(key: string, max: number, now = Date.now()): { ok: true } | { ok: false; retryAfterSec: number } {
  sweep(now);
  const cutoff = now - WINDOW_MS;
  const entries = (windows.get(key) ?? []).filter((t) => t > cutoff);
  if (entries.length >= max) {
    windows.set(key, entries);
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((entries[0]! + WINDOW_MS - now) / 1000)) };
  }
  entries.push(now);
  windows.set(key, entries);
  return { ok: true };
}

/** Drops keys whose newest message has left the window; runs at most once a minute. */
function sweep(now: number): void {
  if (now - lastSweepAt < 60_000) return;
  lastSweepAt = now;
  for (const [key, entries] of windows) {
    const newest = entries[entries.length - 1];
    if (newest === undefined || newest <= now - WINDOW_MS) windows.delete(key);
  }
}

/** Test hook: forgets every window. */
export function __resetVisitorLimiter(): void {
  windows.clear();
  lastSweepAt = 0;
}
