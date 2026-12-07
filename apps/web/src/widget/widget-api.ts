import { readOrQuiet, STREAM_QUIET_MS } from '../lib/read-or-quiet';

/** What the widget draws before the first message. */
export interface WidgetConfig {
  title: string;
  greeting: string;
  color: string;
}

/** One reply event from `POST /messages`. */
export type ReplyEvent =
  | { event: 'reply.started'; data: { conversationId: string | null } }
  | { event: 'reply.working'; data: { step: number } }
  | { event: 'reply.completed'; data: { conversationId: string | null; runId: string; answer: string; mode?: LiveMode } }
  | { event: 'reply.failed'; data: { code: string; message: string; mode?: LiveMode } }
  /** The visitor's message was stored for a teammate: no run, no reply follows on this stream. */
  | { event: 'message.stored'; data: { id: string } };

/** Who answers the conversation: the agent, nobody yet (waiting for a teammate), or a teammate. */
export type LiveMode = 'agent' | 'waiting' | 'human';

/** The teammate in the chat; only the first name is ever sent. */
export interface LiveMember {
  firstName: string;
}

/** A row from the live events stream: a teammate's message or an event line. */
export interface LiveMessage {
  id: string;
  kind: string;
  content: string;
  member?: LiveMember;
  createdAt: string;
}

/** One event on the live stream, `mode` first. */
export type LiveStreamEvent =
  | { event: 'mode'; data: { mode: LiveMode; member?: LiveMember } }
  | { event: 'message'; data: LiveMessage };

/** A restored conversation. */
export interface WidgetConversation {
  mode: LiveMode;
  member: LiveMember | null;
  /** ISO time the current wait started, in `waiting` mode; null otherwise (and from an older API). */
  waitingSince?: string | null;
  messages: WidgetTurn[];
}

/** One turn of a restored conversation. An answer carries the id the visitor rates it by. */
export type WidgetTurn =
  | { role: 'user'; content: string; id?: string }
  | { role: 'assistant'; content: string; runId: string; rating: number | null }
  | { role: 'member'; content: string; name: string; id: string }
  | { role: 'event'; content: string; id: string };

/** A refusal the API answered with a JSON error before any reply event. */
export class WidgetRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

/**
 * Splits Server-Sent Events text into events. A chunk can end in the middle of an event, so
 * the unfinished tail is returned as `carry` and passed back with the next chunk.
 *
 * @param chunk - Newly received text.
 * @param carry - The tail the previous call returned ('' at first).
 * @returns The complete events, in order, and the new tail. Comment lines (`: ping`) and
 *   events whose data is not JSON are skipped.
 */
export function parseSse(chunk: string, carry: string): { events: Array<{ event: string; data: unknown }>; carry: string } {
  const text = (carry + chunk).replace(/\r\n/g, '\n');
  const frames = text.split('\n\n');
  const rest = frames.pop() ?? '';
  const events: Array<{ event: string; data: unknown }> = [];
  for (const frame of frames) {
    let event = 'message';
    let data = '';
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trimStart();
    }
    if (!data) continue;
    try {
      events.push({ event, data: JSON.parse(data) });
    } catch {
      // A malformed frame is dropped; the reply's last event still arrives.
    }
  }
  return { events, carry: rest };
}

/** Calls the widget's public API for one embed. */
export class WidgetApi {
  private readonly base: string;

  /**
   * @param origin - The origin the widget script was loaded from; the API lives there too.
   * @param publicId - The embed's public id.
   * @param visitor - This browser's visitor token.
   */
  constructor(
    origin: string,
    publicId: string,
    private readonly visitor: string,
  ) {
    this.base = `${origin}/api/v1/embed/${encodeURIComponent(publicId)}`;
  }

  /** @returns The embed's title, greeting and colour. @throws {WidgetRequestError} On a refusal. */
  async config(): Promise<WidgetConfig> {
    return (await this.json(await fetch(`${this.base}/config`))) as WidgetConfig;
  }

  /**
   * @param conversationId - A conversation this visitor started.
   * @returns Its turns, oldest first, and who answers now (`agent` when the API sends no mode).
   * @throws {WidgetRequestError} 404 when it is gone or not this visitor's.
   */
  async conversation(conversationId: string): Promise<WidgetConversation> {
    const res = await fetch(`${this.base}/conversations/${encodeURIComponent(conversationId)}`, { headers: { 'X-Acrux-Visitor': this.visitor } });
    const body = (await this.json(res)) as Partial<WidgetConversation>;
    return { mode: body.mode ?? 'agent', member: body.member ?? null, waitingSince: body.waitingSince ?? null, messages: body.messages ?? [] };
  }

  /**
   * Reads the live chat stream until the server ends it (after mode `agent`) or `signal` aborts.
   *
   * @param conversationId - The visitor's conversation.
   * @param onEvent - Called for each `mode` and `message` event.
   * @param signal - Aborts the read.
   * @param quietMs - Longest wait for any byte before the stream counts as dead (the server
   *   pings every 15 s); tests shorten it.
   * @throws {WidgetRequestError} When the API refuses the stream (404, 429).
   * @throws {StreamQuietError} When the stream sends nothing for `quietMs`; the caller reconnects.
   * @throws Network errors, when the connection drops; the caller reconnects.
   */
  async events(
    conversationId: string,
    onEvent: (e: LiveStreamEvent) => void,
    signal?: AbortSignal,
    quietMs: number = STREAM_QUIET_MS,
  ): Promise<void> {
    const res = await fetch(`${this.base}/conversations/${encodeURIComponent(conversationId)}/events`, {
      headers: { 'X-Acrux-Visitor': this.visitor },
      signal,
    });
    if (!res.ok || !res.body) {
      await this.json(res);
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let carry = '';
    for (;;) {
      const { done, value } = await readOrQuiet(reader, quietMs);
      if (done) break;
      const parsed = parseSse(decoder.decode(value, { stream: true }), carry);
      carry = parsed.carry;
      for (const e of parsed.events) onEvent(e as LiveStreamEvent);
    }
  }

  /**
   * Stores the visitor's thumb, and optionally a comment, on one answer. Sending again changes
   * them; leaving `comment` out keeps the stored comment.
   *
   * @param runId - The answer's id, from `reply.completed` or a restored turn.
   * @param rating - 1 for thumbs up, -1 for thumbs down.
   * @param comment - Optional text, at most 2000 characters.
   * @throws {WidgetRequestError} On a refusal (404 when the answer is not this visitor's).
   */
  async feedback(runId: string, rating: 1 | -1, comment?: string): Promise<void> {
    const res = await fetch(`${this.base}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Acrux-Visitor': this.visitor },
      body: JSON.stringify(comment === undefined ? { runId, rating } : { runId, rating, comment }),
    });
    await this.json(res);
  }

  /**
   * Sends one message and reads the reply events as they arrive.
   *
   * @param message - The visitor's text.
   * @param conversationId - The conversation to continue, or null for a new one.
   * @param onEvent - Called for each reply event.
   * @throws {WidgetRequestError} When the API refuses before replying (limit, bad input,
   *   unknown conversation).
   */
  async send(message: string, conversationId: string | null, onEvent: (e: ReplyEvent) => void): Promise<void> {
    const res = await fetch(`${this.base}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Acrux-Visitor': this.visitor },
      body: JSON.stringify(conversationId ? { message, conversationId } : { message }),
    });
    if (!res.ok || !res.body) {
      await this.json(res);
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let carry = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const parsed = parseSse(decoder.decode(value, { stream: true }), carry);
      carry = parsed.carry;
      for (const e of parsed.events) onEvent(e as ReplyEvent);
    }
  }

  private async json(res: Response): Promise<unknown> {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
    if (!res.ok) {
      throw new WidgetRequestError(body?.error?.message ?? 'Something went wrong. Please try again.', res.status, body?.error?.code ?? 'UNKNOWN');
    }
    return body;
  }
}
