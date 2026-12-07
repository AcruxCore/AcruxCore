/** Longest a live-chat Redis call may hold its caller, in milliseconds. */
export const REDIS_CALL_TIMEOUT_MS = 1000;

/**
 * Resolves with the command's result, or with `fallback` after {@link REDIS_CALL_TIMEOUT_MS}.
 *
 * The shared Redis connection queues commands while offline and never gives up, so a bare
 * `await` during an outage would stall the caller until Redis returns. A timeout logs once and
 * resolves; a rejection is logged and resolves to `fallback` too. The timer is always cleared.
 *
 * @param command - The pending Redis call.
 * @param fallback - Value to resolve with on timeout or error.
 * @param label - Name used in the log line.
 * @returns The command's result or `fallback`; never rejects.
 */
export async function bounded<T>(command: Promise<T>, fallback: T, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      console.error(`[live-chat] ${label} timed out after ${REDIS_CALL_TIMEOUT_MS} ms`);
      resolve(fallback);
    }, REDIS_CALL_TIMEOUT_MS);
  });
  const safe = command.catch((err) => {
    console.error(`[live-chat] ${label} failed`, err);
    return fallback;
  });
  try {
    return await Promise.race([safe, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
