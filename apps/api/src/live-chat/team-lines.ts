import type { ChatMessage } from '../gateway/providers/types';

/** Matches the label {@link teamLine} puts in front of a teammate's message. */
const TEAM_LINE_LABEL = /^\[[^\]\n]{1,80} from the team\]: /;

/**
 * The system note a run gets when its history holds teammate lines. Without it a model reads
 * the labelled lines as its own earlier replies, copies the label and answers as the teammate,
 * promising things nobody said.
 */
export const TEAM_LINES_NOTE =
  'Earlier replies in this conversation that start with "[<name> from the team]:" were written by a person on the team, not by you. ' +
  'Reply as yourself: never start a reply with that label, never speak for that person, and never add to what they promised.';

/**
 * How a teammate's message is replayed to the model: an `assistant` turn with the teammate's
 * first name in front, so the model can tell it from its own replies.
 *
 * @param name - The teammate's first name (see `firstName`).
 * @param content - What the teammate wrote.
 * @returns The replayed text, `[<name> from the team]: <content>`.
 */
export function teamLine(name: string, content: string): string {
  return `[${name} from the team]: ${content}`;
}

/**
 * @param message - A replayed history message.
 * @returns Whether it is a teammate's line, as {@link teamLine} writes it.
 */
export function isTeamLine(message: ChatMessage): boolean {
  return message.role === 'assistant' && typeof message.content === 'string' && TEAM_LINE_LABEL.test(message.content);
}
