import { sanitizeForReplay } from '../../evaluations/datasets/history.builder';
import type { ChatMessage } from '../../gateway/providers/types';
import { sliceWhole } from '../../shared/validation';

/**
 * The messages a run sends on its first model call: the prompt's leading system
 * message(s), then the replayable part of the history, then the rest of the rendered
 * prompt, then the user's new turn. The same rule as an eval cell's `spliceHistory`, so a
 * version's system prompt never repeats once per turn.
 *
 * @param rendered - The prompt version rendered with the run's variables.
 * @param history - Earlier turns, oldest first (may be empty).
 * @param message - The new user turn, when given.
 * @param notes - System notes from the platform, placed right after the prompt's own system
 *   message(s) and before the history, so a history cut never drops them.
 * @returns The full message list.
 */
export function buildRunMessages(rendered: ChatMessage[], history: ChatMessage[], message?: string, notes: string[] = []): ChatMessage[] {
  const replayable = history.length ? sanitizeForReplay(history) : [];
  const firstNonSystem = rendered.findIndex((m) => m.role !== 'system');
  const splitAt = firstNonSystem === -1 ? rendered.length : firstNonSystem;
  const system: ChatMessage[] = notes.map((content) => ({ role: 'system', content }));
  const out = [...rendered.slice(0, splitAt), ...system, ...replayable, ...rendered.slice(splitAt)];
  if (message !== undefined) out.push({ role: 'user', content: message });
  return out;
}

/**
 * Cuts an over-long tool result so one tool cannot fill the model's context.
 *
 * @param content - The result as sent to the model.
 * @param max - Most characters kept.
 * @returns `content`, or its first `max` characters plus a marker saying how much was cut.
 *   The cut never splits an emoji (one fewer character is kept instead), since half of one
 *   cannot be stored.
 */
export function capToolResult(content: string, max: number): string {
  if (content.length <= max) return content;
  const kept = sliceWhole(content, max);
  return `${kept}…[truncated: ${content.length - kept.length} characters omitted]`;
}

/**
 * The most conversation history a run replays, as JSON bytes (~50k tokens). Older turns
 * are dropped first, so a long chat keeps working instead of outgrowing the model's
 * context and failing every turn from then on.
 */
export const MAX_CONVERSATION_HISTORY_BYTES = 200_000;

/**
 * Fits a conversation's history into `maxBytes`, newest turns first. A turn is a user
 * message and everything after it up to the next one. Each turn, newest to oldest, is kept
 * whole when it fits what is left of the budget, else without its tool rounds (the user
 * message and the final answer, see {@link compactTurn}), else the walk stops there, so the
 * history stays one unbroken run of the newest turns. Messages before the first user turn
 * are dropped, so the replay never starts with a tool result whose call was cut off
 * (providers refuse that).
 *
 * One turn heavy with tool results therefore costs only its tool rounds, never the
 * earlier turns, which hold what the user said (their name, the question at hand).
 *
 * @param history - Earlier turns, oldest first.
 * @param maxBytes - Budget for `JSON.stringify(result)` in UTF-8 bytes.
 * @returns The kept turns, oldest first, starting with a user message; empty only when
 *   even the newest turn without its tool rounds does not fit.
 */
export function capConversationHistory(history: ChatMessage[], maxBytes: number): ChatMessage[] {
  const turns: ChatMessage[][] = [];
  for (const m of history) {
    if (m.role === 'user') turns.push([m]);
    else turns[turns.length - 1]?.push(m);
  }
  const kept: ChatMessage[][] = [];
  // JSON of the kept messages: `[` and `]`, each message, and a comma between two.
  let bytes = 2;
  let count = 0;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const whole = turns[i]!;
    const choice = [whole, compactTurn(whole)].find((t) => bytes + turnBytes(t, count > 0) <= maxBytes);
    if (!choice) break;
    kept.unshift(choice);
    bytes += turnBytes(choice, count > 0);
    count += choice.length;
  }
  return kept.flat();
}

/**
 * A turn without its tool rounds: the user message, then the final answer when the turn
 * ended in one (an assistant message that asks for no tools).
 *
 * @param turn - One turn, starting with its user message.
 * @returns The user message, and the final answer if any.
 */
function compactTurn(turn: ChatMessage[]): ChatMessage[] {
  const end = turn[turn.length - 1]!;
  const answered = turn.length > 1 && end.role === 'assistant' && !end.tool_calls?.length;
  return answered ? [turn[0]!, end] : [turn[0]!];
}

/** The UTF-8 bytes `messages` add to a JSON array, with the comma before them when it is not empty. */
function turnBytes(messages: ChatMessage[], afterOthers: boolean): number {
  const own = messages.reduce((n, m) => n + Buffer.byteLength(JSON.stringify(m), 'utf8'), 0);
  return own + messages.length - 1 + (afterOthers ? 1 : 0);
}

/**
 * Removes NUL characters, which Postgres cannot store in `text` or `jsonb`.
 *
 * @param text - Any string, typically a tool result or model reply.
 * @returns `text` without `\u0000`.
 */
export function stripNul(text: string): string {
  return text.includes('\u0000') ? text.replace(/\u0000/g, '') : text;
}
