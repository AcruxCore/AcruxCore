/**
 * Longest wait for any byte on a live chat stream before it counts as dead. The server sends a
 * `: ping` every 15 s, so this is three missed pings.
 */
export const STREAM_QUIET_MS = 45_000;

/** Thrown by {@link readOrQuiet} when a stream sent nothing for the quiet limit. */
export class StreamQuietError extends Error {
  constructor(quietMs: number) {
    super(`No data on the stream for ${quietMs} ms`);
    this.name = 'StreamQuietError';
  }
}

/**
 * Reads the next chunk of a streamed response, or gives up when none arrives in time.
 *
 * A socket can stay open after the server behind it is gone (a dev proxy, a laptop waking from
 * sleep, a network switch): the read then never settles, and a stream that only reconnects on
 * an end or an error stops receiving events without saying so. On timeout the reader is
 * cancelled, which drops the connection, so the caller's reconnect can start.
 *
 * @param reader - The response body's reader.
 * @param quietMs - Longest wait for the next chunk, in ms; must be longer than the server's ping.
 * @returns The read result, as `reader.read()` gives it.
 * @throws {StreamQuietError} When nothing arrives within `quietMs`.
 */
export async function readOrQuiet(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  quietMs: number = STREAM_QUIET_MS,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StreamQuietError(quietMs)), quietMs);
  });
  try {
    return await Promise.race([reader.read(), quiet]);
  } catch (err) {
    if (err instanceof StreamQuietError) reader.cancel().catch(() => undefined);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
