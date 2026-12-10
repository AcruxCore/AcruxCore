import { z } from 'zod';
import { RatingSchema } from '../../../traces/feedback/feedback.types';
import { isStorableText } from '../../../shared/validation';
import type { LiveChatMemberRef, LiveChatMode } from '../../../live-chat/live-chat.types';

/** The header that carries the visitor's token. */
export const VISITOR_HEADER = 'x-acrux-visitor';

/** A visitor token: 32–128 URL-safe characters the widget generates once per browser. */
export const VisitorTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/, 'The X-Acrux-Visitor header must be 32 to 128 letters, digits, - or _.');

/** Body of `POST /embed/:publicId/messages`. */
export const WidgetMessageSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, 'The message is empty.')
    .max(2000, 'The message is longer than 2000 characters.')
    // Stored as sent: a NUL or half an emoji would fail the write after the run started.
    .refine(isStorableText, 'The message holds characters that cannot be stored.'),
  conversationId: z.string().uuid().optional(),
});

/** What the widget shows for a failed reply, by error code; never the internal message. */
export function visitorMessageFor(code: string): string {
  if (code === 'BUDGET_EXCEEDED') return 'This assistant has reached its limit for today.';
  if (code === 'FREE_PLAN_ANSWER_LIMIT' || code === 'FREE_MODELS_UNAVAILABLE' || code === 'FREE_MODELS_PAUSED') {
    return 'This assistant is unavailable right now.';
  }
  return 'Something went wrong. Please try again.';
}

/**
 * Body of `POST /embed/:publicId/feedback`: a thumb on one answer and an optional comment.
 * The comment is trimmed; an empty one clears the stored comment, and leaving it out keeps it.
 */
export const WidgetFeedbackSchema = z.object({
  runId: z.string().uuid('runId must be the id of an answer.'),
  rating: RatingSchema,
  comment: z
    .string()
    .trim()
    .max(2000, 'The comment is longer than 2000 characters.')
    .nullable()
    .optional()
    .transform((c) => (c === '' ? null : c)),
});

/** Validated widget feedback. `comment` undefined means "keep the stored comment". */
export type WidgetFeedbackDto = z.infer<typeof WidgetFeedbackSchema>;

/** One turn of a widget conversation as the visitor sees it. */
export type WidgetTurn =
  /** The visitor's message: a run's input, or a message sent during a live chat (only the latter has the stored row `id`). */
  | { role: 'user'; content: string; id?: string }
  /** `runId` is what the visitor rates; `rating` is their thumb on it, or null. */
  | { role: 'assistant'; content: string; runId: string; rating: number | null }
  /** A teammate's message; `name` is their first name. */
  | { role: 'member'; content: string; name: string; id: string }
  /** A centred line such as "Sara joined the chat". */
  | { role: 'event'; content: string; id: string };

/** Response of `GET /embed/:publicId/conversations/:cid`. */
export interface WidgetConversationDto {
  /** Who answers now; the widget reopens its events stream when this is not `agent`. */
  mode: LiveChatMode;
  /** The teammate in the chat while `mode` is `human`; null otherwise. */
  member: LiveChatMemberRef | null;
  /** ISO time the current wait started while `mode` is `waiting`, for the widget's timer; null otherwise. */
  waitingSince: string | null;
  /** Runs and live chat lines merged by time, oldest first. */
  messages: WidgetTurn[];
}

/** What the widget events stream sends; the event name is `type`. */
export type WidgetStreamEvent =
  /** The current mode: first on every stream, then on each change. `agent` ends the stream. */
  | { type: 'mode'; mode: LiveChatMode; member?: LiveChatMemberRef }
  /** A teammate's message or an event line (never the visitor's own messages). */
  | { type: 'message'; id: string; kind: string; content: string; event?: string; member?: LiveChatMemberRef; createdAt: string };
