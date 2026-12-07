import type { Response } from 'express';

/** How often a heartbeat comment is sent while a run streams (15 s, under every proxy's idle cut). */
export const DEFAULT_HEARTBEAT_MS = 15_000;

/**
 * A Server-Sent Events writer for one response. It opens the stream lazily, on the first
 * event, so a request refused before the run starts still gets a normal JSON error with
 * its status code. After that, a `: ping` comment goes out every heartbeat interval, so
 * nginx and Cloudflare do not cut a long step.
 *
 * A client that disconnects only stops the writing: the caller's run carries on and is
 * recorded.
 */
export class SseWriter {
  private opened = false;
  private closed = false;
  private timer: NodeJS.Timeout | undefined;

  /**
   * @param res - The Express response.
   * @param heartbeatMs - Heartbeat interval; `AGENT_SSE_HEARTBEAT_MS` overrides the default.
   * @param onHeartbeat - Called after each ping is written (the live chat stream refreshes the
   *   visitor's online marker with it); must not throw.
   */
  constructor(
    private readonly res: Response,
    private readonly heartbeatMs = Number(process.env.AGENT_SSE_HEARTBEAT_MS ?? DEFAULT_HEARTBEAT_MS),
    private readonly onHeartbeat?: () => void,
  ) {
    res.on('close', () => {
      this.closed = true;
      this.stopHeartbeat();
    });
  }

  /** @returns Whether any event has been written, i.e. the status and headers are sent. */
  get started(): boolean {
    return this.opened;
  }

  /**
   * Writes one event, opening the stream first if needed.
   *
   * @param event - Event name (`run.started`, `step.llm`, …).
   * @param data - JSON-serializable payload.
   */
  send(event: string, data: unknown): void {
    if (this.closed) return;
    if (!this.opened) this.open();
    this.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  /** Ends the stream (no-op when the client already left). */
  end(): void {
    this.stopHeartbeat();
    if (!this.closed) this.res.end();
  }

  private open(): void {
    this.opened = true;
    this.res.status(200);
    this.res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    this.res.setHeader('Cache-Control', 'no-cache, no-transform');
    this.res.setHeader('Connection', 'keep-alive');
    // nginx buffers proxied responses unless told not to.
    this.res.setHeader('X-Accel-Buffering', 'no');
    this.res.flushHeaders();
    this.timer = setInterval(() => {
      if (this.closed) return;
      this.res.write(': ping\n\n');
      this.onHeartbeat?.();
    }, this.heartbeatMs);
  }

  private stopHeartbeat(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
