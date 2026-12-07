import { ApiError } from '@/api/client';

/**
 * What to show when taking a chat fails. Losing the race to a teammate is a 409
 * `HANDOVER_ALREADY_TAKEN` whose `takenBy` names them; the same code without `takenBy` means the
 * caller already has it. Anything else shows the API's message.
 *
 * @param err - What the take mutation threw.
 * @returns One sentence for the card or the thread.
 */
export function takeErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.code === 'HANDOVER_ALREADY_TAKEN') {
    // No `takenBy` when the caller already has the chat: the API's message says so.
    if (!('takenBy' in err.extra)) return err.message;
    const who = typeof err.extra['takenBy'] === 'string' && err.extra['takenBy'] ? err.extra['takenBy'] : 'Someone from the team';
    return `${who} already took this chat.`;
  }
  return err instanceof Error ? err.message : 'Could not take the chat.';
}
