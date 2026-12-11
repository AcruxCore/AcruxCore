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
 * The contact method decides the one required contact parameter: `email`, `phone`, or for
 * `either` a single `contact` that the server splits into an address and a number. Two optional
 * fields under `either` (JSON Schema cannot say "one of") let a small model leave both out
 * (issue #959). Each custom field becomes a string parameter named
 * by its key and described by its hint. Nothing here goes into the team's prompt.
 *
 * When the same run also offers `request_human`, the description sends a visitor who wants a
 * person there first and asks for contact details only once nobody is free. Without that, the
 * "ask for it first" sentence wins and the model never calls `request_human`.
 *
 * @param settings - Valid lead settings.
 * @param opts.liveChat - True when the run also offers the `request_human` tool.
 * @returns The tool definition handed to the gateway.
 */
export function leadToolDefinition(settings: LeadSettings, opts: { liveChat?: boolean } = {}): ToolDefinition {
  const contact = CONTACT_WORDS[settings.contact];
  const properties: Record<string, { type: string; description: string }> = {};
  const required: string[] = [];

  if (settings.contact === 'either') {
    properties['contact'] = {
      type: 'string',
      description: "The visitor's email address or phone number, exactly as they typed it. If they gave both, include both.",
    };
  } else {
    properties[settings.contact] = { type: 'string', description: `The ${contact} exactly as the visitor typed it.` };
  }
  required.push(settings.contact === 'either' ? 'contact' : settings.contact);

  properties['name'] = { type: 'string', description: "The visitor's name, if they gave it." };
  properties['topic'] = { type: 'string', description: 'One sentence on what the visitor needs.' };
  properties['handoff'] = { type: 'boolean', description: 'True if the visitor asked to talk to a person.' };
  required.push('topic', 'handoff');

  for (const f of settings.fields) {
    // `contact` became reserved with issue #959; a field saved under it before then reads the
    // contact the tool already asks for rather than replacing it.
    if (Object.hasOwn(properties, f.key)) continue;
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
        (opts.liveChat
          ? `If they want a person, call request_human first; ask for their ${contact} only when its result says nobody is available. `
          : `If they want a person and have not given their ${contact} yet, ask for it first. `) +
        'Never make up contact details.',
      parameters: { type: 'object', properties, required },
    },
  };
}
