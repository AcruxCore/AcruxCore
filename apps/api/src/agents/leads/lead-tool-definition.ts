import type { ToolDefinition } from '../../gateway/providers/types';
import { LEAD_TOOL_NAME, type LeadContact, type LeadSettings } from './leads.types';

/** How each contact method is named in the tool description. */
const CONTACT_WORDS: Record<LeadContact, string> = {
  email: 'email address',
  phone: 'phone number',
  either: 'email address or phone number',
};

/**
 * Builds the `capture_lead` function the model sees, from an agent's lead settings.
 *
 * The contact method decides which of `email` and `phone` exist and which is required.
 * With `either`, neither is listed as required (JSON Schema cannot say "one of"); the server
 * checks for one when the tool is called. Each custom field becomes a string parameter named
 * by its key and described by its hint. Nothing here goes into the team's prompt.
 *
 * @param settings - Valid lead settings.
 * @returns The tool definition handed to the gateway.
 */
export function leadToolDefinition(settings: LeadSettings): ToolDefinition {
  const contact = CONTACT_WORDS[settings.contact];
  const properties: Record<string, { type: string; description: string }> = {};
  const required: string[] = [];

  if (settings.contact !== 'phone') {
    properties['email'] = { type: 'string', description: 'The email address exactly as the visitor typed it.' };
  }
  if (settings.contact !== 'email') {
    properties['phone'] = { type: 'string', description: 'The phone number exactly as the visitor typed it.' };
  }
  if (settings.contact === 'email') required.push('email');
  if (settings.contact === 'phone') required.push('phone');

  properties['name'] = { type: 'string', description: "The visitor's name, if they gave it." };
  properties['topic'] = { type: 'string', description: 'One sentence on what the visitor needs.' };
  properties['handoff'] = { type: 'boolean', description: 'True if the visitor asked to talk to a person.' };
  required.push('topic', 'handoff');

  for (const f of settings.fields) {
    properties[f.key] = { type: 'string', description: f.hint };
    if (f.required) required.push(f.key);
  }

  return {
    type: 'function',
    function: {
      name: LEAD_TOOL_NAME,
      description:
        `Save a visitor's contact details so the team can follow up. Call it once the visitor has given their ${contact} ` +
        'because they asked to talk to a person, asked to be contacted, or need help you cannot give. ' +
        `If they want a person and have not given their ${contact} yet, ask for it first. Never make up contact details.`,
      parameters: { type: 'object', properties, required },
    },
  };
}
