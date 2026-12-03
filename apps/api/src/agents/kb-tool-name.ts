/** Longest slug kept after the `search_` prefix. */
const MAX_SLUG = 50;

/**
 * The function name an attached knowledge base is offered to the model under:
 * `search_` + its name lower-cased, every run of characters outside `[a-z0-9]` turned
 * into one `_`, trimmed of `_` and cut to 50 characters. Two bases whose names differ
 * only in punctuation or case get the same name, which the agent refuses at save time.
 *
 * @param kbName - The knowledge base's name.
 * @returns e.g. `search_product_docs`; `search_knowledge` when nothing usable is left.
 */
export function kbToolName(kbName: string): string {
  return `search_${slugOf(kbName)}`;
}

/**
 * The function name a tables knowledge base is offered under: `query_` + the same slug
 * {@link kbToolName} builds.
 *
 * @param kbName - The knowledge base's name.
 * @returns e.g. `query_sales`; `query_knowledge` when nothing usable is left.
 */
export function tableToolName(kbName: string): string {
  return `query_${slugOf(kbName)}`;
}

/**
 * The tool name for a base of either kind.
 *
 * @param kbName - The knowledge base's name.
 * @param kind - `tables` bases are queried, `documents` bases are searched.
 */
export function baseToolName(kbName: string, kind: 'documents' | 'tables'): string {
  return kind === 'tables' ? tableToolName(kbName) : kbToolName(kbName);
}

function slugOf(kbName: string): string {
  const slug = kbName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/_+$/g, '');
  return slug || 'knowledge';
}
