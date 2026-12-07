import type { ToolDefinition } from '../../gateway/providers/types';
import type { LeadContact } from '../../agents/leads/leads.types';
import { CONTACT_WORDS } from '../live-chat.types';

/** Name of the built-in tool a widget run of a live chat agent is offered. Reserved: no prompt tool may use it. */
export const REQUEST_HUMAN_TOOL_NAME = 'request_human';

/** Longest `reason` stored on a handover; the rest is cut. */
export const MAX_HANDOVER_REASON_CHARS = 500;

/** What the model is told when a teammate is coming (or already has the chat). */
export const CONNECTED_TOOL_MESSAGE = 'A person from the team will join shortly. Tell the visitor to wait here.';

/**
 * What the model is told when nobody is Available.
 *
 * @param leadCapture - Whether the agent collects contact details; off means "try again later".
 * @param contact - The agent's lead contact method; ignored when `leadCapture` is false.
 * @returns The sentence for the tool result's `message`.
 */
export function notConnectedToolMessage(leadCapture: boolean, contact: LeadContact): string {
  return leadCapture
    ? `Nobody from the team is available right now. Ask the visitor to leave their ${CONTACT_WORDS[contact]} so the team can reply.`
    : 'Nobody from the team is available right now. Ask the visitor to try again later.';
}

/**
 * The `request_human` function the model sees. It takes no settings: whether the call connects
 * is decided on the server when it is made, from who is Available.
 *
 * @returns The tool definition handed to the gateway.
 */
export function requestHumanToolDefinition(): ToolDefinition {
  return {
    type: 'function',
    function: {
      name: REQUEST_HUMAN_TOOL_NAME,
      description:
        'Connect the visitor with a person from the team. Call it when the visitor asks to talk to a person, a human or support staff. ' +
        'The result says whether someone is coming; tell the visitor exactly that, in one short sentence.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'One sentence on what the visitor needs.' },
        },
        required: ['reason'],
      },
    },
  };
}
