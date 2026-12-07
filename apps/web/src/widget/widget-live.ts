import { STREAM_QUIET_MS } from '../lib/read-or-quiet';
import { WidgetRequestError, type LiveMember, type LiveMode, type WidgetApi } from './widget-api';

/** Seconds to wait before each reconnect attempt; the last value repeats. */
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000];

/** A teammate message, event line or live visitor message as drawn in the log. */
export interface LiveRow {
  id: string;
  kind: 'member' | 'event';
  content: string;
  name?: string;
}

/**
 * Remembers which live rows the log already shows, by id, so a row that arrives both on the
 * stream and in a refetch is drawn once. The stream and the conversation read carry the same
 * stored row id.
 */
export class SeenRows {
  private readonly ids = new Set<string>();

  /** @returns false when the id was already shown, so the caller skips drawing it. */
  add(id: string): boolean {
    if (this.ids.has(id)) return false;
    this.ids.add(id);
    return true;
  }

  /** @returns Whether the id is shown already. */
  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** Forgets everything (a new conversation). */
  clear(): void {
    this.ids.clear();
  }
}

/** @returns Whether a refusal will not heal by retrying: any 4xx except 429. */
function isTerminal(err: unknown): boolean {
  return err instanceof WidgetRequestError && err.status !== 429 && err.status < 500;
}

/** What the channel tells the widget. */
export interface LiveHandlers {
  onMode(mode: LiveMode, member: LiveMember | null): void;
  onRow(row: LiveRow): void;
  /** The channel stopped without the mode returning to `agent` (the conversation is gone or refused). */
  onClosed(): void;
}

/**
 * The live chat events stream for one conversation: opens it, reads the conversation once the
 * server confirms the subscription (to catch rows published before it), reconnects with backoff
 * after a drop or 45 s without a byte, and closes itself when the mode returns to `agent`.
 */
export class LiveChannel {
  private abort: AbortController | null = null;
  private cid: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /**
   * @param api - The embed's API client.
   * @param seen - Rows already in the log.
   * @param handlers - Receives modes and new rows.
   * @param delays - Reconnect delays in ms; tests shorten them.
   * @param quietMs - Silence after which an open stream counts as dead; tests shorten it.
   */
  constructor(
    private readonly api: WidgetApi,
    private readonly seen: SeenRows,
    private readonly handlers: LiveHandlers,
    private readonly delays: number[] = RECONNECT_DELAYS_MS,
    private readonly quietMs: number = STREAM_QUIET_MS,
  ) {}

  /** @returns Whether a stream is open or waiting to reconnect. */
  get isOpen(): boolean {
    return this.abort !== null;
  }

  /** Opens the stream for a conversation; does nothing when it is already open for it. */
  open(conversationId: string): void {
    if (this.abort && this.cid === conversationId) return;
    this.close();
    this.cid = conversationId;
    this.abort = new AbortController();
    void this.run(conversationId, this.abort);
  }

  /** Stops the stream and any pending reconnect. */
  close(): void {
    this.abort?.abort();
    this.abort = null;
    this.cid = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async run(cid: string, ctl: AbortController): Promise<void> {
    const live = (): boolean => this.abort === ctl;
    const stop = (): void => {
      if (!live()) return;
      this.close();
      this.handlers.onClosed();
    };
    let attempt = 0;
    while (live()) {
      let ended = false;
      // Assigned in the stream callback, which control-flow narrowing cannot see; the cast keeps the type.
      let synced = null as Promise<{ err: unknown } | null> | null;
      // The server sends `mode` only once it has subscribed, so a conversation read started after
      // that event sees every row published before the subscription: a teammate who joined or
      // wrote while the reply was still streaming, or while the stream was down. Rows from both
      // routes carry the stored id, so the overlap is drawn once.
      const sync = async (): Promise<{ err: unknown } | null> => {
        try {
          const conv = await this.api.conversation(cid);
          if (!live()) return null;
          for (const t of conv.messages) {
            if (t.role === 'member') this.deliver({ id: t.id, kind: 'member', content: t.content, name: t.name });
            else if (t.role === 'event') this.deliver({ id: t.id, kind: 'event', content: t.content });
          }
          return null;
        } catch (err) {
          return { err };
        }
      };
      const stream = this.api
        .events(
          cid,
          (e) => {
            if (!live()) return;
            attempt = 0;
            if (e.event === 'mode') {
              this.handlers.onMode(e.data.mode, e.data.member ?? null);
              if (e.data.mode === 'agent') ended = true;
              synced ??= sync();
            } else if (e.event === 'message' && (e.data.kind === 'member' || e.data.kind === 'event')) {
              this.deliver({ id: e.data.id, kind: e.data.kind, content: e.data.content, ...(e.data.member ? { name: e.data.member.firstName } : {}) });
            }
          },
          ctl.signal,
          this.quietMs,
        )
        .then(() => null, (err: unknown) => ({ err }));
      const failure = await stream;
      const syncFailure = synced ? await synced : null;
      if (!live()) return;
      if (failure && isTerminal(failure.err)) return stop();
      // A refused read is final; any other failed read is retried with the next stream.
      if (syncFailure && isTerminal(syncFailure.err)) return stop();
      if (ended) {
        this.close();
        return;
      }
      const delay = this.delays[Math.min(attempt, this.delays.length - 1)]!;
      attempt++;
      await new Promise<void>((resolve) => {
        this.timer = setTimeout(resolve, delay);
      });
    }
  }

  private deliver(row: LiveRow): void {
    if (this.seen.add(row.id)) this.handlers.onRow(row);
  }
}
