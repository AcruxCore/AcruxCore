/** Shortest and longest wait a visitor can be held in the queue, in seconds (the API's range). */
export const LIVE_CHAT_WAIT_MIN = 30;
export const LIVE_CHAT_WAIT_MAX = 600;
/** Wait limit of an agent that never set one. */
export const LIVE_CHAT_WAIT_DEFAULT = 120;

/**
 * Checks the wait limit as typed, so the form can say what is wrong before the API refuses it.
 *
 * @param value - The input's text; blank, decimals and anything outside 30-600 are refused.
 * @returns The message to show under the field, or null when the value can be saved.
 */
export function liveChatWaitError(value: string): string | null {
  const n = Number(value);
  const ok = value.trim() !== '' && Number.isInteger(n) && n >= LIVE_CHAT_WAIT_MIN && n <= LIVE_CHAT_WAIT_MAX;
  return ok ? null : `Enter a whole number of seconds from ${LIVE_CHAT_WAIT_MIN} to ${LIVE_CHAT_WAIT_MAX}.`;
}
