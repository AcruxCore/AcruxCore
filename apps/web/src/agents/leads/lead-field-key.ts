/** Parameter names the `capture_lead` tool owns; a custom field may not take them. */
export const RESERVED_LEAD_KEYS = ['email', 'phone', 'contact', 'name', 'topic', 'handoff'];

/** Most custom fields one agent may ask for. */
export const MAX_LEAD_FIELDS = 5;

/**
 * Turns a field's label into the parameter name the model sees: "Team size" → `team_size`.
 * The server checks the same rule (`^[a-z][a-z0-9_]{0,39}$`), so a key made here is valid
 * unless the label has no letter to start with, which yields `field`.
 *
 * @param label - What the team typed as the field's label.
 * @returns Lowercase letters, digits and underscores, starting with a letter, at most 40.
 */
export function keyFromLabel(label: string): string {
  const key = label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/, '')
    .slice(0, 40)
    .replace(/_+$/, '');
  return key || 'field';
}
