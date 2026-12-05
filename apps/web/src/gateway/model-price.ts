import type { GatewayModelKind } from '@/api';

/**
 * What bills a call to a model of this kind. Chat calls use both prices. Embedding calls are
 * billed on input tokens only (`tokens / 1e6 x inputPricePerM` in apps/api), so the output
 * price is never read. A rerank call is billed on input tokens or on searches, whichever its
 * provider reports (`rerankCost` in apps/api), so its form adds a per-search price. A decision
 * call uses both prices when both are set, and the provider's reported cost otherwise
 * (`decisionCost` in apps/api); it has no cached price.
 *
 * @param kind - A model kind.
 * @returns `'input-output'`, `'input'` or `'decision'`.
 */
export function priceBilling(kind: GatewayModelKind): 'input-output' | 'input' | 'decision' {
  if (kind === 'embedding' || kind === 'rerank') return 'input';
  if (kind === 'decision') return 'decision';
  return 'input-output';
}

/** The hint under each price field of a decision model. */
export const DECISION_PRICE_FIELD_HINT = "Your provider's price. If either price is blank, the cost your provider reports is used.";

/** The hint under the input price field of a kind billed on input tokens only. */
export const INPUT_ONLY_PRICE_FIELD_HINT =
  "Your provider's price, billed per 1M input tokens. If blank, the whole call counts as $0.";

/** The hint under a rerank model's input price: it applies only to a call billed per token. */
export const RERANK_TOKEN_PRICE_FIELD_HINT =
  "For a reranker billed per 1M input tokens (Jina, Cohere rerank-v5.0). If no price fits a call, the cost your provider reports is used.";

/** The hint under a rerank model's per-search price. */
export const RERANK_SEARCH_PRICE_FIELD_HINT =
  'For a reranker billed per search, per 1,000 searches (Cohere rerank-v3.5 and v4.0). One search is one query with up to 100 documents.';

/**
 * The hint under each price field in the model dialog. The gateway logs a null cost
 * when either price is missing, so one blank field zeroes the whole call.
 */
export const PRICE_FIELD_HINT = "Your provider's price. If either price is blank, the whole call counts as $0.";

/**
 * The hint under the cached-input price field. Blank keeps the gateway's default cache
 * rate for the provider: half the input price, or a tenth for Anthropic models.
 */
export const CACHED_PRICE_FIELD_HINT =
  "Your provider's price for prompt tokens it serves from cache. Blank = 0.5× input (0.1× for Claude and Gemini, 0.25× for Gemini 1.5 and 2.0).";

// A team model without both prices also stops the built-in price list from pricing SDK and
// OTLP spans that name it, so those spans are stored with no cost too (issue #825).
const SPAN_NOTE = 'Traced spans for this model get no cost either.';

// Formats a nullable per-1M price for display.
function price(n: number | null): string {
  return n == null ? '—' : `$${n}`;
}

/**
 * The price line under a registered model on the Models page, plus a warning when the
 * gateway cannot cost its calls.
 *
 * The gateway logs a null cost when *either* price is missing (`computeCostFromPrices`
 * in apps/api), and Usage and budgets add a null cost as $0. So one missing price
 * zeroes the whole call, not only the missing side, and the warning says so. Traced spans
 * that name the model are stored with no cost too, even when the built-in price list knows
 * the model.
 *
 * @param inputPricePerM - USD per million input tokens, or null when unknown.
 * @param outputPricePerM - USD per million output tokens, or null when unknown.
 * @param cachedInputPricePerM - USD per million cached input tokens, or null for the
 *   provider's default cache rate. Shown only when set.
 * @param kind - The model's kind; chat when omitted. Embedding and rerank are billed on input
 *   only, so they warn only about a missing input price. Decision never warns: without both
 *   prices its cost is the one the provider reports.
 * @param searchPricePerK - USD per 1,000 searches, read only for a rerank model, as in the
 *   gateway. A reranker billed by the search (Cohere rerank-v3.5) has this price and no input
 *   price, and its calls are costed, so it gets its price shown and no warning.
 * @returns `text`, the short price line, and `warning`, a full sentence to show on its
 *   own line (it must not be truncated), or null when both prices are set.
 */
export function modelPriceText(
  inputPricePerM: number | null,
  outputPricePerM: number | null,
  cachedInputPricePerM: number | null = null,
  kind: GatewayModelKind = 'chat',
  searchPricePerK: number | null = null,
): { text: string; warning: string | null } {
  const billing = priceBilling(kind);
  if (billing === 'decision') {
    if (inputPricePerM == null || outputPricePerM == null) return { text: 'cost reported by the provider', warning: null };
    return { text: `in ${price(inputPricePerM)} / out ${price(outputPricePerM)} per 1M`, warning: null };
  }
  if (billing === 'input') {
    if (kind === 'rerank' && searchPricePerK != null) {
      const perSearch = `${price(searchPricePerK)} per 1K searches`;
      return { text: inputPricePerM == null ? perSearch : `in ${price(inputPricePerM)} per 1M / ${perSearch}`, warning: null };
    }
    if (inputPricePerM == null) {
      return {
        text: 'no price set',
        warning: `No input price set, so calls through this model are counted as $0 in Usage and budgets. ${SPAN_NOTE}`,
      };
    }
    return { text: `in ${price(inputPricePerM)} per 1M`, warning: null };
  }
  if (inputPricePerM == null && outputPricePerM == null) {
    return {
      text: 'no price set',
      warning: `Calls through this model are counted as $0 in Usage and budgets. ${SPAN_NOTE}`,
    };
  }
  const cached = cachedInputPricePerM == null ? '' : ` / cached ${price(cachedInputPricePerM)}`;
  const text = `in ${price(inputPricePerM)}${cached} / out ${price(outputPricePerM)} per 1M`;
  if (inputPricePerM != null && outputPricePerM != null) return { text, warning: null };
  const [missing, other] = inputPricePerM == null ? ['input', 'output'] : ['output', 'input'];
  return {
    text,
    warning: `No ${missing} price set, so calls through this model are counted as $0 in Usage and budgets — ${other} tokens included. ${SPAN_NOTE}`,
  };
}
